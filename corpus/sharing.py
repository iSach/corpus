"""Account-to-account grants for the public metadata of approved papers."""
from contextlib import contextmanager
import json

from fastapi import HTTPException, Query

from .accounts import email_address
from .db import connection, url
from .query import fts_literal


def project_scope(accounts, owner_id, body):
    mode = body.get('mode')
    if mode == 'all':
        return None
    if mode != 'selected':
        raise ValueError('Choose the entire library or selected projects')
    projects = body.get('projects')
    if not isinstance(projects, list) or not projects or not all(isinstance(p, str) for p in projects):
        raise ValueError('Select at least one project')
    with connection(accounts.library(owner_id), True) as db:
        known = {row['id'] for row in db.execute('SELECT id FROM fields')}
    if not known.issuperset(projects):
        raise ValueError('Choose projects from your library')
    return json.dumps(list(dict.fromkeys(projects)))


@contextmanager
def shared_library(accounts, owner_id):
    """Resolve the grant for this recipient on every list or detail request."""
    with accounts.registry() as registry:
        grant = registry.execute('''
            SELECT u.email, s.projects FROM library_shares s JOIN users u ON u.id=s.owner_id
            WHERE s.owner_id=? AND s.recipient_id=? AND u.status='active'
        ''', (owner_id, accounts.user_id.get())).fetchone()
    if grant is None:
        raise HTTPException(404, 'This shared library is unavailable')
    with connection(accounts.library(owner_id), True) as db:
        db.execute('BEGIN')
        yield db, grant


def approved_scope(projects, project=''):
    where = ["p.admission='approved'"]
    params = []
    membership = 'SELECT 1 FROM paper_projects pp WHERE pp.paper_id=p.id'
    # The requested filter must independently match a visible project.
    if project:
        membership += ' AND pp.field_id=?'
        params.append(project)
    if projects is not None:
        membership += ' AND pp.field_id IN (SELECT value FROM json_each(?))'
        params.append(projects)
    if params:
        where.append(f'EXISTS ({membership})')
    return where, params


def source_url(value):
    try:
        return url(value)
    except ValueError:
        return ''


def install_routes(app, accounts, limits):
    @app.get('/api/shares')
    def shares():
        user_id = accounts.user_id.get()
        with accounts.registry() as db:
            sent = [
                {**dict(row), 'projects': json.loads(row['projects']) if row['projects'] is not None else None}
                for row in db.execute('''
                    SELECT u.id, u.email, u.status, s.projects
                    FROM library_shares s JOIN users u ON u.id=s.recipient_id
                    WHERE s.owner_id=? ORDER BY u.email, u.id
                ''', (user_id,))
            ]
            received = [dict(row) for row in db.execute('''
                SELECT u.id, u.email FROM library_shares s JOIN users u ON u.id=s.owner_id
                WHERE s.recipient_id=? AND u.status='active' ORDER BY u.email, u.id
            ''', (user_id,))]
        return {'sent': sent, 'received': received}

    @app.post('/api/shares', status_code=201)
    def create_share(body: dict):
        owner_id = accounts.user_id.get()
        if not limits.allow('share-recipient:' + owner_id, 30, 300):
            raise HTTPException(429, 'Too many attempts. Try again in a few minutes.')
        email = email_address(body.get('email'))
        projects = project_scope(accounts, owner_id, body)
        with accounts.registry() as db:
            db.execute('BEGIN IMMEDIATE')
            recipient = db.execute("SELECT id FROM users WHERE email=? AND status='active'", (email,)).fetchone()
            if recipient is None or recipient['id'] == owner_id:
                raise HTTPException(404, 'Enter the sign-in email of another active Corpus account')
            result = db.execute('''
                INSERT INTO library_shares(owner_id,recipient_id,projects) VALUES(?,?,?)
                ON CONFLICT(owner_id,recipient_id) DO NOTHING
            ''', (owner_id, recipient['id'], projects))
            if not result.rowcount:
                raise HTTPException(409, 'This person already has access. Choose Edit to change it.')
        return {'shared': True}

    @app.put('/api/shares/{recipient_id}')
    def update_share(recipient_id: str, body: dict):
        owner_id = accounts.user_id.get()
        projects = project_scope(accounts, owner_id, body)
        with accounts.registry() as db:
            result = db.execute('UPDATE library_shares SET projects=? WHERE owner_id=? AND recipient_id=?',
                                (projects, owner_id, recipient_id))
            if not result.rowcount:
                raise HTTPException(404, 'Share not found')
        return {'shared': True}

    @app.delete('/api/shares/{recipient_id}')
    def revoke_share(recipient_id: str):
        with accounts.registry() as db:
            db.execute('DELETE FROM library_shares WHERE owner_id=? AND recipient_id=?',
                       (accounts.user_id.get(), recipient_id))
        return {'revoked': True}

    @app.get('/api/shared/{owner_id}')
    def papers(owner_id: str, q: str = Query('', max_length=300), project: str = '',
               limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        with shared_library(accounts, owner_id) as (db, grant):
            projects = grant['projects']
            where, params = approved_scope(projects, project)
            q = q.strip()
            if q:
                terms = [fts_literal(word) for word in q.split() if any(ch.isalnum() for ch in word)]
                if terms:
                    # The normal library FTS also indexes private notes and tags.
                    where.append("""(p.id IN (SELECT paper_id FROM paper_fts WHERE paper_fts MATCH ?)
                                  OR lower(p.doi)=? OR lower(p.arxiv_id)=? OR lower(p.openreview_id)=?)""")
                    params.extend(['{title authors abstract} : (' + ' AND '.join(terms) + ')',
                                   q.lower(), q.lower(), q.lower()])
                else:
                    where.append('0')
            matching = ' FROM papers p WHERE ' + ' AND '.join(where)
            total = db.execute('SELECT count(*)' + matching, params).fetchone()[0]
            rows = db.execute('SELECT p.id,p.title,p.authors,p.venue,p.year' + matching +
                              ' ORDER BY p.year DESC,p.title COLLATE NOCASE,p.id LIMIT ? OFFSET ?',
                              [*params, limit, offset])
            return {
                'owner': {'id': owner_id, 'email': grant['email']},
                'projects': [dict(row) for row in db.execute('''
                    SELECT id,label,symbol,color FROM fields
                    WHERE ? IS NULL OR id IN (SELECT value FROM json_each(?)) ORDER BY rowid
                ''', (projects, projects))],
                'papers': [{**dict(row), 'authors': json.loads(row['authors'])} for row in rows],
                'total': total,
            }

    @app.get('/api/shared/{owner_id}/paper')
    def paper(owner_id: str, id: str):
        with shared_library(accounts, owner_id) as (db, grant):
            projects = grant['projects']
            where, params = approved_scope(projects)
            row = db.execute('''
                SELECT p.id,p.title,p.authors,p.venue,p.year,p.abstract,
                       p.canonical_url,p.doi,p.arxiv_id,p.openreview_id
                FROM papers p WHERE p.id=? AND ''' + ' AND '.join(where), [id, *params]).fetchone()
            if row is None:
                raise HTTPException(404, 'This shared paper is unavailable')
            result = {**dict(row), 'authors': json.loads(row['authors']), 'canonical_url': source_url(row['canonical_url'])}
            result['projects'] = [dict(item) for item in db.execute('''
                SELECT f.id,f.label,f.symbol,f.color FROM paper_projects pp JOIN fields f ON f.id=pp.field_id
                WHERE pp.paper_id=? AND (? IS NULL OR f.id IN (SELECT value FROM json_each(?))) ORDER BY f.rowid
            ''', (id, projects, projects))]
            result['artifacts'] = [
                {'kind': artifact['kind'], 'url': link}
                for artifact in db.execute('SELECT kind,url FROM artifacts WHERE paper_id=? ORDER BY id', (id,))
                if (link := source_url(artifact['url']))
            ]
            return result
