from contextlib import asynccontextmanager
from collections import defaultdict, deque
from pathlib import Path
import asyncio, hashlib, hmac, json, logging, os, secrets, sqlite3, time
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from .config import Settings, ROOT
from .accounts import Accounts, install_routes as install_account_routes
from .sharing import install_routes as install_sharing_routes
from .agent import MCP_PATH, install_mcp, library_route
from .db import connection, initialize, validate_paper, find_duplicate, duplicate_candidates, add_run, write_paper, get_paper, search, readonly_sql
from .query import QueryError, compile_query
from .exporting import export_papers, export_papers_list, get_preferences, save_preferences, set_exclusions
from .stats import stats
from .ai_review import worker as ai_worker, enabled as ai_enabled, backend as ai_backend, install_routes as install_ai_routes
from .jobs import worker
from .sources import fetch_metadata, MetadataFetchError
from .topics import list_topics, save_topic
from .topic_criteria import install_routes as install_criteria_routes
from .passkeys import Passkeys, install_routes as install_passkey_routes
from .inbox import install_routes as install_inbox_routes
from .review import install_routes as install_review_routes, prepare_pending, save_assessment
from .capture import install_routes as install_capture_routes
from .venues import install_routes as install_venue_routes, worker as venue_worker

log=logging.getLogger('corpus')

def hash_password(password,salt):
    return hashlib.scrypt(password.encode(),salt=bytes.fromhex(salt),n=16384,r=8,p=1).hex()

def setup_auth(settings):
    created={}
    with connection(settings) as db:
        r=db.execute('SELECT * FROM credential WHERE id=1').fetchone()
        if settings.password or not r:
            password=settings.password or secrets.token_urlsafe(18)
            salt=secrets.token_hex(16)
            db.execute('INSERT OR REPLACE INTO credential VALUES(1,?,?)',(salt,hash_password(password,salt)))
            if not settings.password: created['password']=password
    tokenfile=settings.data_dir/'ingest-token'
    if not settings.ingest_token:
        if tokenfile.exists(): settings.ingest_token=tokenfile.read_text().strip()
        else:
            settings.ingest_token=secrets.token_urlsafe(32)
            fd=os.open(tokenfile,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
            with os.fdopen(fd,'w') as f: f.write(settings.ingest_token+'\n')
    if created:
        path=settings.data_dir/'initial-credentials.json'
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
        with os.fdopen(fd,'w') as f: json.dump(created,f)
        log.warning('Initial login password saved to %s (mode 0600).',path)

class Limiter:
    def __init__(self): self.calls=defaultdict(deque)
    def allow(self,key,count,seconds):
        now=time.monotonic(); values=self.calls[key]
        while values and values[0]<now-seconds: values.popleft()
        if len(values)>=count: return False
        values.append(now)
        # Bound bookkeeping under many distinct remote IPs.
        if len(self.calls)>10000:
            for k in list(self.calls):
                if not self.calls[k] or self.calls[k][-1]<now-seconds: del self.calls[k]
        return True

def create_app(settings=None):
    owner_settings=settings or Settings()
    accounts=Accounts(owner_settings)
    settings=accounts.settings
    limits=Limiter()
    passkeys=Passkeys(settings)
    tasks={}
    ai_started=set()
    worker_stop=None
    worker_loop=None
    def start_workers(user_id):
        # Workers belong to the application's lifespan, including when ASGI
        # clients dispatch requests from a different event loop.
        if asyncio.get_running_loop() is not worker_loop:
            worker_loop.call_soon_threadsafe(start_workers,user_id)
            return
        concrete=accounts.library(user_id)
        if user_id not in tasks:
            tasks[user_id]=[]
            if concrete.pdf_jobs:
                tasks[user_id].append(asyncio.create_task(worker(concrete,worker_stop)))
                if concrete.venue_checks: tasks[user_id].append(asyncio.create_task(venue_worker(concrete,worker_stop)))
        # Claude settings can be switched on later from the admin page; the
        # worker then idles whenever reviews are off again.
        if ai_enabled(concrete) and user_id not in ai_started:
            ai_started.add(user_id)
            tasks[user_id].append(asyncio.create_task(ai_worker(concrete,worker_stop)))
    @asynccontextmanager
    async def lifespan(app):
        nonlocal worker_stop,worker_loop
        worker_loop=asyncio.get_running_loop()
        initialize(owner_settings); setup_auth(owner_settings)
        accounts.initialize()
        worker_stop=asyncio.Event()
        with accounts.registry() as registry:
            members=[dict(r) for r in registry.execute("SELECT id,status FROM users WHERE status!='invited'")]
        for member in members:
            user_id=member['id']
            concrete=accounts.library(user_id)
            initialize(concrete)
            with connection(concrete) as db: prepare_pending(db)
            scope=settings.current.set(concrete)
            try: passkeys.initialize()
            finally: settings.current.reset(scope)
            if member['status']=='active': start_workers(user_id)
        try:
            async with mcp_manager.run():
                yield
        finally:
            worker_stop.set()
            for group in tasks.values():
                for task in group: await task
            tasks.clear()
            ai_started.clear()
    app=FastAPI(title='Corpus',docs_url=None,redoc_url=None,openapi_url=None,lifespan=lifespan)
    app.state.settings=owner_settings
    app.state.accounts=accounts
    app.state.passkeys=passkeys
    public_routes = {'/api/session', '/api/login', '/api/config', '/api/passkeys/authenticate/options',
                     '/api/passkeys/authenticate/verify', '/api/invitations/inspect', '/api/invitations/accept'}
    review_agent_routes = {'/api/review/work', '/api/review/text', '/api/review/assessments'}

    def reject_key(message):
        return JSONResponse({'detail': message}, status_code=401, headers={'WWW-Authenticate': 'Bearer'})

    @app.middleware('http')
    async def gate(request, call_next):
        path, method = request.url.path, request.method
        supplied = request.headers.get('authorization', '')
        is_mcp = path == MCP_PATH
        is_api = path.startswith('/api/')
        user_id, agent_kind, user = None, None, None
        if is_mcp or (supplied and is_api):
            user_id = accounts.key_user(supplied, 'library')
            if user_id:
                if not is_mcp and not library_route(method, path):
                    return JSONResponse({'detail': 'This endpoint requires a browser session'}, status_code=403)
                agent_kind = 'library'
            elif not is_mcp and (path == '/api/ingest' or path in review_agent_routes):
                user_id = accounts.key_user(supplied, 'ingest')
                server_token = owner_settings.ingest_token
                if not user_id and server_token and hmac.compare_digest(
                    supplied.encode(), ('Bearer '+server_token).encode()
                ):
                    user_id = 'owner'
                if user_id:
                    agent_kind = 'ingest'
            if not user_id:
                return reject_key('A valid Corpus Bearer key is required')
        elif path == '/api/ingest':
            return reject_key('A valid ingest Bearer token is required')
        elif is_api:
            user = accounts.session_user(request)
            if not user and path not in public_routes:
                return JSONResponse({'detail': 'Sign in to Corpus'}, status_code=401)
            if user:
                user_id = user['id']
        request.state.agent_kind = agent_kind
        request.state.authenticated = user_id is not None

        origin = request.headers.get('origin')
        if origin and (is_mcp or (not agent_kind and method not in ('GET', 'HEAD', 'OPTIONS'))):
            allowed_origin = (owner_settings.public_origin or str(request.base_url)) if is_mcp else str(request.base_url)
            if origin.rstrip('/') != allowed_origin.rstrip('/'):
                return JSONResponse({'detail': 'Cross-origin writes are not allowed'}, status_code=403)

        limit = owner_settings.pdf_max_bytes if path == '/api/catalog/pdf' else 2_000_000
        too_large = JSONResponse({'detail': f'Request exceeds {limit//1_000_000} MB'}, status_code=413)
        length = request.headers.get('content-length')
        if length:
            try:
                if int(length) > limit:
                    return too_large
            except ValueError:
                return JSONResponse({'detail': 'Invalid Content-Length'}, status_code=400)
        # Bound streaming/chunked bodies too, before FastAPI or the MCP SDK parses JSON.
        if method in ('POST', 'PUT', 'PATCH'):
            chunks = []
            size = 0
            async for chunk in request.stream():
                size += len(chunk)
                if size > limit:
                    return too_large
                chunks.append(chunk)
            request._body = b''.join(chunks)

        if path == '/api/config' and not user_id and request.query_params.get('email'):
            selected = accounts.by_email(request.query_params['email'])
            if selected and selected['status'] == 'active':
                user_id = selected['id']
        if path in ('/api/passkeys/authenticate/options', '/api/passkeys/authenticate/verify'):
            ip = request.client.host if request.client else 'unknown'
            if not limits.allow('passkey-select:'+ip, 30, 300):
                return JSONResponse({'detail': 'Too many attempts; try again in five minutes'}, status_code=429)
            selected = accounts.by_email(request.query_params.get('email', ''))
            if not selected or selected['status'] != 'active':
                return JSONResponse({'detail': 'Passkey sign-in is unavailable. Check your email or use your password.'}, status_code=400)
            user_id = selected['id']

        user_id = user_id or 'owner'
        scope = settings.current.set(accounts.library(user_id))
        identity = accounts.user_id.set(user_id)
        try:
            response = await call_next(request)
        finally:
            accounts.user_id.reset(identity)
            settings.current.reset(scope)
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'same-origin'
        response.headers['X-Frame-Options'] = 'DENY'
        if is_api or is_mcp:
            response.headers['Cache-Control'] = 'no-store'
        return response
    @app.exception_handler(QueryError)
    async def query_error(request,e): return JSONResponse({'detail':{'message':e.message,'position':e.position}},status_code=400)
    @app.exception_handler(ValueError)
    async def value_error(request,e): return JSONResponse({'detail':str(e)},status_code=400)
    @app.exception_handler(sqlite3.Error)
    async def database_error(request,e): return JSONResponse({'detail':str(e)},status_code=400)
    @app.get('/api/config')
    def config(request:Request):
        with connection(settings,True) as db: fields=[dict(r) for r in db.execute('SELECT id,label,symbol,color FROM fields ORDER BY rowid')] if request.state.authenticated else []
        return {'fields':fields,'auth_required':not settings.dev,'sql_local_only':settings.sql_local_only,'passkeys':passkeys.status(request), 'ai_review':{'enabled':ai_enabled(settings),'model':settings.ai_model,'backend':ai_backend(settings)} if request.state.authenticated or settings.dev else None}
    @app.get('/api/topics')
    def topics():
        with connection(settings,True) as db: return {'topics':list_topics(db)}
    @app.post('/api/topics')
    def update_topic(body:dict):
        with connection(settings) as db:
            db.execute('BEGIN IMMEDIATE')
            return {'topic':save_topic(db,body)}
    @app.get('/api/session')
    def session(request:Request):
        user=accounts.session_user(request)
        return {'authenticated':True,'user':user} if user else {'authenticated':False}
    def check_password(request,password):
        ip=request.client.host if request.client else 'unknown'
        if not limits.allow('login:'+ip,10,300): raise HTTPException(429,'Too many login attempts; try again in five minutes')
        if not isinstance(password,str) or len(password)>1000: raise HTTPException(400,'Invalid password')
        with connection(settings,True) as db: r=db.execute('SELECT * FROM credential WHERE id=1').fetchone()
        if not hmac.compare_digest(hash_password(password,r['salt']),r['password_hash']): raise HTTPException(401,'Incorrect password')
    issue_session=accounts.issue_session
    @app.post('/api/login')
    def login(request:Request,body:dict):
        selected=accounts.by_email(body.get('email',''))
        concrete=accounts.library(selected['id']) if selected and selected['status']=='active' else owner_settings
        scope=settings.current.set(concrete)
        try:
            check_password(request,body.get('password',''))
        finally:
            settings.current.reset(scope)
        if not selected or selected['status']!='active': raise HTTPException(401,'Incorrect password')
        return issue_session(selected['id'])
    install_account_routes(app,accounts,limits,hash_password,start_workers)
    install_sharing_routes(app, accounts, limits)
    install_passkey_routes(app,passkeys,limits,check_password,issue_session)
    install_inbox_routes(app,settings)
    install_review_routes(app,settings)
    install_ai_routes(app,settings)
    install_criteria_routes(app,settings)
    install_capture_routes(app,settings,limits)
    install_venue_routes(app,settings,limits)
    @app.post('/api/logout')
    def logout(request:Request):
        with accounts.session_lock: accounts.sessions.pop(request.cookies.get('corpus_session',''),None)
        r=JSONResponse({'authenticated':False}); r.delete_cookie('corpus_session'); return r
    @app.get('/api/papers')
    def papers(q:str='',facets:str='{}',limit:int=100,offset:int=0,sort:str=''):
        if not 1<=limit<=500 or offset<0: raise HTTPException(400,'Invalid pagination')
        with connection(settings,True) as db: return search(db,q,json.loads(facets),limit,offset,sort or None)
    @app.get('/api/paper')
    def paper(id:str,q:str=''):
        with connection(settings,True) as db: p=get_paper(db,id,q)
        if p is None: raise HTTPException(404,'Paper not found')
        return p
    @app.delete('/api/paper')
    def delete_paper(id:str):
        with connection(settings) as db:
            db.execute('BEGIN IMMEDIATE')
            if not db.execute('SELECT 1 FROM papers WHERE id=?',(id,)).fetchone():
                raise HTTPException(404,'Paper not found')
            db.execute('DELETE FROM paper_fts WHERE paper_id=?',(id,))
            db.execute('DELETE FROM papers WHERE id=?',(id,))
        return {'deleted':True}
    @app.post('/api/duplicates')
    def duplicates(body:dict):
        if not isinstance(body.get('title',''),str): raise ValueError('Title must be text')
        with connection(settings,True) as db: return {'candidates':duplicate_candidates(db,body,body.get('id'))}
    @app.post('/api/papers')
    def save_paper(request:Request,body:dict):
        with connection(settings) as db:
            db.execute('BEGIN IMMEDIATE')
            pid=body.get('id'); old=get_paper(db,pid) if pid else None
            if pid and old is None: raise HTTPException(404,'Paper not found')
            p=validate_paper(db,body,old)
            duplicate=find_duplicate(db,p,settings.dedupe_threshold,pid)
            if duplicate: raise HTTPException(409,{'message':'This paper already exists','duplicate':duplicate})
            run=None
            if not pid:
                agent = request.state.agent_kind == 'library'
                run=add_run(db,'library-agent' if agent else 'manual','Added by API' if agent else 'Added by hand')
                db.execute('UPDATE ingest_run SET accepted=1 WHERE id=?',(run,))
            pid=write_paper(db,p,run,pid,query='Added by hand')
            # An owner's venue is final: the published-version check never overrides it.
            if old and any(p[k]!=old.get(k) for k in ('venue','venue_class','year')):
                db.execute("UPDATE papers SET venue_source='manual' WHERE id=?",(pid,))
            return {'paper':get_paper(db,pid)}
    @app.post('/api/metadata')
    def metadata(body:dict):
        if not limits.allow('metadata',30,60): raise HTTPException(429,'Metadata rate limit reached; retry in one minute')
        identifier=body.get('identifier','')
        if not isinstance(identifier,str) or len(identifier)>3000: raise ValueError('Invalid identifier')
        try: return fetch_metadata(identifier)
        except MetadataFetchError as e: raise HTTPException(502,'Metadata source unavailable: '+str(e)[:300])
        except ValueError: raise
        except Exception as e: raise HTTPException(502,'Metadata source unavailable: '+str(e)[:300])
    @app.post('/api/ingest')
    def ingest(request:Request,body:dict):
        if not limits.allow('ingest',20,60): raise HTTPException(429,'At most 20 ingest batches per minute')
        items=body.get('papers')
        if not isinstance(items,list) or not 1<=len(items)<=100: raise ValueError('papers must contain 1–100 proposals')
        default_agent = 'library-agent' if request.state.agent_kind == 'library' else 'ingest-agent'
        agent=body.get('agent',body.get('agent_identifier',default_agent)); query=body.get('query','')
        if not isinstance(agent,str) or not agent.strip() or len(agent)>200 or not isinstance(query,str) or len(query)>4000: raise ValueError('Invalid agent or query')
        # Items that carry only an `identifier` (URL, DOI or arXiv id) are resolved
        # server-side first, outside the write transaction, so the network lookup
        # never holds the database lock. The browser extensions use this.
        resolve_errors={}
        for i,item in enumerate(items):
            if isinstance(item,dict) and not item.get('title') and 'identifier' in item:
                try:
                    ident=item['identifier']
                    if not isinstance(ident,str) or not 1<=len(ident.strip())<=3000: raise ValueError('identifier must be a link, DOI or arXiv id')
                    found=fetch_metadata(ident.strip())
                    items[i]={**{k:v for k,v in item.items() if k!='identifier'},**{k:v for k,v in found.items() if k not in item or not item[k]}}
                except (ValueError,MetadataFetchError) as e: resolve_errors[i]=str(e)[:300]
                except Exception as e: resolve_errors[i]='Metadata source unavailable: '+str(e)[:300]
        with connection(settings) as db:
            db.execute('BEGIN IMMEDIATE')
            run=add_run(db,agent,query,len(items),body.get('extra',{}))
            results=[]; counts={'accepted':0,'duplicate':0,'rejected':0}
            for i,item in enumerate(items):
                db.execute('SAVEPOINT ingest_item')
                try:
                    if i in resolve_errors: raise ValueError(resolve_errors[i])
                    p=validate_paper(db,item,ingest=True)
                    item_query=item.get('query',query)
                    if not isinstance(item_query,str) or len(item_query)>4000: raise ValueError('Item query must be text under 4,000 characters')
                    dup=find_duplicate(db,p,settings.dedupe_threshold)
                    if dup:
                        db.execute('INSERT INTO provenance(paper_id,run_id,query,status,similarity,reason) VALUES(?,?,?,?,?,?)',(dup['id'],run,item_query,'duplicate',dup['similarity'],dup['reason']))
                        counts['duplicate']+=1
                        results.append({'index':i,'status':'duplicate','id':dup['id'],'admission':dup['admission'],'reason':dup['reason'],'similarity':dup['similarity']})
                    else:
                        near=duplicate_candidates(db,p)
                        similarity=near[0]['similarity'] if near else 0
                        pid=write_paper(db,p,run,query=item_query,similarity=similarity,admission='pending')
                        if 'assessment' in item:
                            if not isinstance(item['assessment'],dict) or item['assessment'].get('stage','abstract')!='abstract':
                                raise ValueError('Ingest assessments must be abstract-only; prepare and inspect the PDF for a full-text check')
                            save_assessment(db,pid,item['assessment'],'agent:'+agent)
                        counts['accepted']+=1; results.append({'index':i,'status':'accept','id':pid,'admission':'pending','reason':'Queued in Inbox for approval'})
                    db.execute('RELEASE ingest_item')
                except (ValueError,sqlite3.IntegrityError,QueryError,HTTPException) as e:
                    db.execute('ROLLBACK TO ingest_item'); db.execute('RELEASE ingest_item')
                    counts['rejected']+=1; results.append({'index':i,'status':'reject','reason':str(e.detail) if isinstance(e,HTTPException) else str(e)})
            extra=body.get('extra',{})
            db.execute('UPDATE ingest_run SET accepted=?,duplicate=?,rejected=?,extra=? WHERE id=?',(counts['accepted'],counts['duplicate'],counts['rejected'],json.dumps({'agent_metadata':extra,'results':results},ensure_ascii=False),run))
            return {'run_id':run,'results':results,'queued':counts['accepted'],**counts}
    @app.post('/api/sql')
    def sql(request:Request,body:dict):
        if request.state.agent_kind:
            raise HTTPException(403, 'SQL requires a browser session')
        if settings.sql_local_only and (not request.client or request.client.host not in ('127.0.0.1','::1','testclient')): raise HTTPException(403,'SQL is restricted to localhost')
        return readonly_sql(settings,body.get('sql',''))
    @app.get('/api/smart-lists')
    def lists():
        with connection(settings,True) as db:
            return {'lists':[{**dict(r),'facets':json.loads(r['facets'])} for r in db.execute('SELECT * FROM smart_lists ORDER BY name')]}
    @app.post('/api/smart-lists')
    def save_list(request:Request,body:dict):
        name=body.get('name',''); query=body.get('query',''); kind=body.get('kind','query')
        if not isinstance(name,str) or not 1<=len(name.strip())<=100 or kind not in ('query','sql'): raise ValueError('A name (1–100 characters) and valid kind are required')
        if not isinstance(query,str): raise ValueError('Query must be text')
        facets=body.get('facets',{})
        if kind=='query': compile_query(query,facets)
        else: sql(request,{'sql':query})
        with connection(settings) as db:
            db.execute('INSERT INTO smart_lists(name,query,kind,facets) VALUES(?,?,?,?) ON CONFLICT(name) DO UPDATE SET query=excluded.query,kind=excluded.kind,facets=excluded.facets',(name.strip(),query,kind,json.dumps(facets if kind=='query' else {})))
        return {'saved':True}
    @app.delete('/api/smart-lists/{id}')
    def delete_list(id:int):
        with connection(settings) as db: db.execute('DELETE FROM smart_lists WHERE id=?',(id,))
        return {'deleted':True}
    @app.get('/api/stats')
    def statistics():
        with connection(settings,True) as db: return stats(db,settings)
    @app.post('/api/export')
    def export(body:dict):
        with connection(settings,True) as db: return export_papers(db,body)
    @app.get('/api/export/papers')
    def export_list():
        with connection(settings,True) as db: return {'papers':export_papers_list(db),**get_preferences(db)}
    @app.put('/api/export/settings')
    def export_settings(body:dict):
        with connection(settings) as db: return save_preferences(db,body.get('settings'))
    @app.post('/api/export/exclusions')
    def export_exclusions(body:dict):
        with connection(settings) as db: return set_exclusions(db,body.get('ids'),body.get('excluded'))
    @app.post('/api/artifacts/{id}/cache')
    @app.post('/api/artifacts/{id}/retry')
    def retry(id:int):
        with connection(settings) as db:
            paper=db.execute('SELECT p.admission FROM papers p JOIN artifacts a ON a.paper_id=p.id WHERE a.id=?',(id,)).fetchone()
            if paper and paper['admission']!='approved': raise HTTPException(409,'Approve this paper in the Inbox before downloading PDFs')
            changed=db.execute("UPDATE artifacts SET fetch_status='pending',error=NULL WHERE id=? AND kind='pdf' AND fetch_status IN ('failed','linked')",(id,)).rowcount
        return {'queued':bool(changed)}
    @app.get('/api/artifacts/{id}/file')
    def file(id:int):
        with connection(settings,True) as db: r=db.execute("SELECT * FROM artifacts WHERE id=? AND fetch_status='cached'",(id,)).fetchone()
        if not r or not r['local_path']: raise HTTPException(404,'PDF is not cached')
        path=Path(r['local_path']).resolve()
        if not path.is_relative_to(settings.cache_dir) or not path.is_file(): raise HTTPException(404,'Cached PDF is missing')
        return FileResponse(path,media_type='application/pdf',filename=path.name,content_disposition_type='inline')
    @app.get('/api/artifacts/{id}/page')
    def artifact_page(id:int,page:int=1):
        if page < 1:
            raise ValueError('Page numbers start at 1')
        with connection(settings,True) as db:
            text = db.execute(
                "SELECT t.text, (SELECT count(*) FROM pdf_text WHERE paper_id=a.paper_id AND artifact_id=a.id) pages "
                "FROM artifacts a JOIN pdf_text t ON t.paper_id=a.paper_id AND t.artifact_id=a.id "
                "WHERE a.id=? AND a.kind='pdf' AND a.fetch_status='cached' AND t.page=?", (id,page)
            ).fetchone()
        if not text:
            raise HTTPException(404, 'Cached PDF page not found')
        return {'artifact_id': id, 'page': page, 'pages': text['pages'], 'text': text['text']}

    mcp_manager = install_mcp(app)
    app.mount('/static',StaticFiles(directory=ROOT/'static'),name='static')
    @app.get('/')
    def index(): return FileResponse(ROOT/'static'/'index.html',media_type='text/html')
    return app
