"""Invite lifecycle, administrator boundaries, and private-library isolation."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
from urllib.parse import urlsplit, parse_qs, urlencode
import time

import pytest
from fastapi.testclient import TestClient

from corpus.app import create_app
from corpus.config import Settings
from corpus.db import connection, initialize, add_run, validate_paper, write_paper
from corpus import accounts as account_module, jobs, sources
from helpers import Authenticator, pdf_bytes

ORIGIN = 'https://corpus.example'
PASSWORD = 'existing-owner-password'
MEMBER_PASSWORD = 'my-private-member-password'


@pytest.fixture
def site(tmp_path):
    settings = Settings(data_dir=tmp_path, password=PASSWORD, ingest_token='owner-ingest', pdf_jobs=False,
                        public_origin=ORIGIN, passkey_origin=ORIGIN, secure_cookie=True)
    app = create_app(settings)
    with TestClient(app, base_url=ORIGIN) as admin:
        assert admin.post('/api/login', json={'password':PASSWORD}).status_code == 200
        yield app, admin, settings


def invitation(admin, email='friend@example.org', delivery='link'):
    response = admin.post('/api/admin/invitations', json={'email':email,'delivery':delivery})
    assert response.status_code == 200, response.text
    return response.json()


def token(invite):
    return parse_qs(urlsplit(invite['url']).fragment)['invite'][0]


def join(app, invite):
    client = TestClient(app, base_url=ORIGIN)
    response = client.post('/api/invitations/accept', json={'token':token(invite), 'password':MEMBER_PASSWORD})
    assert response.status_code == 200, response.text
    return client, response.json()['user']

def test_sharing_limits_search_and_detail_to_approved_papers_in_granted_projects(site):
    app, owner, settings = site
    friend, friend_user = join(app, invitation(owner))
    stranger, _ = join(app, invitation(owner, 'stranger@example.org'))

    def project(topic_id, label):
        assert owner.post('/api/topics', json={'id': topic_id, 'label': label}).is_success

    def add(title, **metadata):
        response = owner.post('/api/papers', json={'title': title, **metadata})
        assert response.is_success, response.text
        return response.json()['paper']['id']

    project('public-project', 'Public project')
    project('private-project', 'Private project')
    paper_id = add('Experiments with conditional distributions',
                   field='private-project', projects=['private-project', 'public-project'],
                   authors=['Amelia Researcher'], abstract='Simulation of epistemic uncertainty.',
                   doi='10.5555/corpus-shared', notes='Confidential notesecret',
                   rel=9, state='reviewed', starred=True, tags=['tagsecret'],
                   artifacts=[{'kind': 'pdf', 'url': 'https://example.org/paper.pdf'}])
    private_id = add('Private baseline validation', projects=['private-project'])
    unfiled_id = add('Independent result')
    with connection(settings) as db:
        upload_id = db.execute(
            "INSERT INTO artifacts(paper_id,kind,url,local_path) VALUES(?,'pdf','upload:private','/private.pdf')",
            (paper_id,),
        ).lastrowid
        db.execute('INSERT INTO pdf_text(paper_id,artifact_id,page,text) VALUES(?,?,1,?)',
                   (paper_id, upload_id, 'uploadsecret'))
        run = add_run(db, 'fixture', 'Pending candidate')
        pending_id = write_paper(db, validate_paper(db, {
            'title': 'Pending candidate', 'projects': ['public-project']
        }), run, admission='pending')

    path = '/api/shared/owner'

    def detail_path(paper_id):
        return f'{path}/paper?{urlencode({"id": paper_id})}'

    detail = detail_path(paper_id)
    assert friend.get(detail).status_code == 404
    assert stranger.get(path).status_code == 404
    assert not friend.get('/api/shares').json()['received']
    assert owner.post('/api/shares', json={'email': 'friend@example.org', 'mode': 'selected', 'projects': []}).status_code == 400
    assert owner.post('/api/shares', json={'email': 'friend@example.org', 'mode': 'selected',
                                          'projects': ['missing']}).status_code == 400
    grant = {'email': 'Friend@Example.org', 'mode': 'selected', 'projects': ['public-project']}
    assert owner.post('/api/shares', json=grant).status_code == 201
    assert owner.post('/api/shares', json={**grant, 'mode': 'all'}).status_code == 409
    assert owner.get('/api/shares').json()['sent'][0]['projects'] == ['public-project']
    assert friend.get('/api/shares').json()['received'] == [{'id': 'owner', 'email': None}]
    assert not stranger.get('/api/shares').json()['received']
    assert stranger.get(detail).status_code == 404
    assert owner.get(path).status_code == 404

    result = friend.get(path).json()
    assert result['total'] == 1
    assert [topic['id'] for topic in result['projects']] == ['public-project']
    assert result['papers'] == [{
        'id': paper_id, 'title': 'Experiments with conditional distributions',
        'authors': ['Amelia Researcher'], 'venue': '', 'year': None
    }]
    response = friend.get(detail)
    assert response.is_success, response.text
    shared = response.json()
    assert [topic['id'] for topic in shared['projects']] == ['public-project']
    assert shared['artifacts'] == [{'kind': 'pdf', 'url': 'https://example.org/paper.pdf'}]
    assert set(shared) == {'id', 'title', 'authors', 'venue', 'year', 'abstract',
                           'canonical_url', 'doi', 'arxiv_id', 'openreview_id', 'projects', 'artifacts'}
    for query in ('Amelia uncertainty', '10.5555/corpus-shared', 'conditional'):
        assert friend.get(path, params={'q': query}).json()['total'] == 1
    for query in ('notesecret', 'tagsecret', 'uploadsecret', 'Private baseline', 'notes:notesecret'):
        assert friend.get(path, params={'q': query}).json()['total'] == 0
    assert friend.get(path, params={'project': 'private-project'}).json()['total'] == 0
    assert friend.get(path, params={'project': 'public-project'}).json()['total'] == 1
    for hidden_id in (pending_id, private_id, unfiled_id):
        assert friend.get(detail_path(hidden_id)).status_code == 404
    assert friend.get(f'/api/artifacts/{upload_id}/file').status_code == 404
    assert friend.patch(detail, json={'notes': 'overwrite'}).status_code == 405
    assert friend.get('/api/papers').json()['total'] == 0
    assert friend.delete('/api/paper', params={'id': paper_id}).status_code == 404

    live_id = add('A second public result', projects=['public-project'])
    assert friend.get(detail_path(live_id)).is_success
    assert friend.get(path, params={'limit': 1, 'offset': 1}).json()['total'] == 2

    manage = f"/api/shares/{friend_user['id']}"
    assert stranger.put(manage, json={'mode': 'all'}).status_code == 404
    assert stranger.delete(manage).is_success
    assert friend.get(detail).is_success
    assert owner.put(manage, json={'mode': 'all'}).is_success
    project('new-project', 'New project after sharing')
    new_id = add('Longitudinal measurement after sharing', projects=['new-project'])
    assert friend.get(path).json()['total'] == 5
    assert friend.get(detail_path(new_id)).is_success
    assert friend.get(detail_path(unfiled_id)).is_success
    assert friend.get(detail_path(pending_id)).status_code == 404
    assert owner.put(manage, json={'mode': 'selected', 'projects': ['new-project']}).is_success
    assert friend.get(detail).status_code == 404
    assert friend.get(detail_path(new_id)).is_success
    assert owner.delete(manage).is_success
    assert friend.get(path).status_code == 404
    assert not friend.get('/api/shares').json()['received']


def test_active_members_can_share_and_api_keys_cannot_open_shared_libraries(site):
    app, owner, _ = site
    alice, alice_user = join(app, invitation(owner, 'alice@example.org'))
    pending = invitation(owner, 'bob@example.org')
    assert alice.post('/api/shares', json={'email': 'bob@example.org', 'mode': 'all'}).status_code == 404
    bob, bob_user = join(app, pending)
    assert alice.post('/api/shares', json={'email': 'alice@example.org', 'mode': 'all'}).status_code == 404
    assert alice.post('/api/papers', json={'title': 'A paper from a non-admin library'}).is_success
    assert alice.post('/api/shares', json={'email': 'bob@example.org', 'mode': 'all'}).status_code == 201
    key = bob.post('/api/account/api-key').json()['token']
    path = f"/api/shared/{alice_user['id']}"
    assert bob.get(path).json()['total'] == 1
    for endpoint in (path, '/api/shares'):
        assert bob.get(endpoint, headers={'Authorization': f'Bearer {key}'}).status_code == 403
        assert TestClient(app, base_url=ORIGIN).get(endpoint).status_code == 401
    assert owner.get(path).status_code == 404
    assert owner.post(f"/api/admin/accounts/{alice_user['id']}/status", json={'status': 'disabled'}).is_success
    assert not bob.get('/api/shares').json()['received']
    assert bob.get(path).status_code == 404
    assert owner.post(f"/api/admin/accounts/{alice_user['id']}/status", json={'status': 'active'}).is_success
    assert bob.get(path).is_success
    assert owner.post(f"/api/admin/accounts/{bob_user['id']}/status", json={'status': 'disabled'}).is_success
    assert bob.get(path).status_code == 401


def test_existing_library_becomes_admin_without_moving_or_replacing_data(tmp_path):
    settings = Settings(data_dir=tmp_path, password=PASSWORD, ingest_token='owner-ingest', pdf_jobs=False)
    initialize(settings)
    with connection(settings) as db:
        run = add_run(db, 'fixture', 'Existing library')
        paper_id = write_paper(db, validate_paper(db, {'title':'Existing private paper','notes':'Keep me'}), run)
    with TestClient(create_app(settings)) as client:
        result = client.post('/api/login', json={'password':PASSWORD}).json()
        assert result['user']['id'] == 'owner' and result['user']['role'] == 'admin'
        assert client.get('/api/paper', params={'id':paper_id}).json()['notes'] == 'Keep me'
        assert settings.database == tmp_path / 'corpus.sqlite3'


def test_invite_is_bound_to_email_and_only_sets_up_on_password_submission(site):
    app, admin, settings = site
    invite = invitation(admin, 'Friend@Example.org')
    key = token(invite)
    assert urlsplit(invite['url']).query == ''
    assert invite['email'] == 'friend@example.org'
    visitor = TestClient(app, base_url=ORIGIN)
    assert visitor.get(invite['url']).status_code == 200  # Email scanners do not consume the link.
    for _ in range(2):
        result = visitor.post('/api/invitations/inspect', json={'token':key})
        assert result.status_code == 200 and result.json()['email'] == 'friend@example.org'
    assert visitor.post('/api/invitations/accept', json={'token':key,'password':'short'}).status_code == 400
    result = visitor.post('/api/invitations/accept', json={'token':key,'password':MEMBER_PASSWORD,'role':'admin','email':'attacker@example.org'})
    assert result.status_code == 200
    user = result.json()['user']
    assert user['role'] == 'member' and user['email'] == 'friend@example.org'
    assert visitor.get('/api/papers').json()['total'] == 0
    assert visitor.get('/api/config').json()['fields'] == [{'id':'unfiled','label':'Unfiled','symbol':'','color':''}]
    assert visitor.post('/api/invitations/accept', json={'token':key,'password':MEMBER_PASSWORD}).status_code == 400
    with app.state.accounts.registry() as db:
        stored = db.execute('SELECT * FROM invitations').fetchone()
        assert stored['token_hash'] != key and stored['used']
    assert key.encode() not in (settings.data_dir/'accounts.sqlite3').read_bytes()


def test_expired_revoked_and_replaced_links_cannot_be_used(site):
    app, admin, _ = site
    old = invitation(admin)
    current = invitation(admin)
    visitor = TestClient(app, base_url=ORIGIN)
    assert visitor.post('/api/invitations/inspect', json={'token':token(old)}).status_code == 400
    assert admin.post(f"/api/admin/invitations/{current['id']}/revoke").status_code == 200
    assert visitor.post('/api/invitations/inspect', json={'token':token(current)}).status_code == 400
    expired = invitation(admin)
    with app.state.accounts.registry() as db:
        db.execute('UPDATE invitations SET expires=? WHERE id=?', (time.time()-1,expired['id']))
    assert visitor.post('/api/invitations/accept', json={'token':token(expired),'password':MEMBER_PASSWORD}).status_code == 400


def test_only_admin_can_invite_list_revoke_or_disable(site):
    app, admin, _ = site
    member, user = join(app, invitation(admin))
    visitor = TestClient(app, base_url=ORIGIN)
    for client, expected in ((visitor,401),(member,403)):
        assert client.get('/api/admin/accounts').status_code == expected
        assert client.post('/api/admin/invitations',json={'email':'other@example.org'}).status_code == expected
        assert client.post('/api/admin/invitations/anything/revoke').status_code == expected
        assert client.post(f"/api/admin/accounts/{user['id']}/status",json={'status':'disabled'}).status_code == expected
    assert admin.post('/api/admin/accounts/owner/status',json={'status':'disabled'}).status_code == 400
    assert admin.get('/api/session').json()['user']['role'] == 'admin'


def test_library_isolation_including_guessed_ids_sql_exports_and_pdf_files(site, monkeypatch):
    app, admin, settings = site
    alice, a = join(app, invitation(admin,'alice@example.org'))
    bob, b = join(app, invitation(admin,'bob@example.org'))
    clients = [(admin,'owner','Admin confidential'), (alice,a['id'],'Alice confidential'), (bob,b['id'],'Bob confidential')]
    monkeypatch.setattr(sources,'safe_download',lambda url,max_bytes:pdf_bytes())
    for client, user_id, title in clients:
        response = client.post('/api/papers',json={'title':title,'doi':'10.5555/same','notes':title,'artifacts':[{'kind':'pdf','url':'https://example.org/same.pdf'}]})
        assert response.status_code == 200, response.text
        paper = response.json()['paper']
        with connection(app.state.accounts.library(user_id)) as db:
            artifact = dict(db.execute('SELECT * FROM artifacts').fetchone())
        jobs.fetch_one(app.state.accounts.library(user_id),artifact)
        assert client.get(f"/api/artifacts/{artifact['id']}/file").status_code == 200
        assert client.get('/api/paper',params={'id':paper['id']}).json()['title'] == title
        assert client.get('/api/papers').json()['total'] == 1
        result = client.post('/api/sql',json={'sql':'SELECT title FROM papers'}).json()
        assert result['rows'] == [{'title':title}]
        assert client.post('/api/sql',json={'sql':'SELECT * FROM users'}).status_code == 400
        assert client.post('/api/sql',json={'sql':"ATTACH DATABASE '../accounts.sqlite3' AS other"}).status_code == 400
        exported = client.post('/api/export',json={'scope':'all','format':'json'}).json()
        assert title in str(exported)
        assert client.get('/api/stats').json()['total'] == 1
    for client, _, title in clients:
        assert client.get('/api/papers',params={'q':title.split()[0]}).json()['total'] == 1
        for other in ('Admin','Alice','Bob'):
            if other not in title:
                assert client.get('/api/papers',params={'q':other}).json()['total'] == 0
    assert len({app.state.accounts.library(uid).cache_dir for _,uid,_ in clients}) == 3
    # An ID that exists only in another library cannot be read, changed, or deleted.
    admin_only = admin.post('/api/papers',json={'title':'Only the owner has this paper'}).json()['paper']['id']
    assert alice.get('/api/paper',params={'id':admin_only}).status_code == 404
    assert alice.post('/api/papers',json={'id':admin_only,'notes':'overwrite'}).status_code == 404
    assert alice.delete('/api/paper',params={'id':admin_only}).status_code == 404
    assert alice.post('/api/topics',json={'id':'alice-only','label':'Alice topic'}).status_code == 200
    assert all(topic['id'] != 'alice-only' for topic in admin.get('/api/topics').json()['topics'])


def test_owner_ingest_token_always_targets_owner_even_with_member_cookie(site):
    app, admin, _ = site
    member, _ = join(app,invitation(admin))
    response = member.post('/api/ingest', headers={'Authorization':'Bearer owner-ingest'},json={'papers':[{'title':'Owner automatic discovery'}]})
    assert response.status_code == 200, response.text
    assert admin.get('/api/inbox').json()['total'] == 1
    assert member.get('/api/inbox').json()['total'] == 0
    assert member.post('/api/ingest',json={'papers':[{'title':'Wrong token'}]}).status_code == 401


def test_personal_ingest_tokens_target_their_own_library_and_can_be_revoked(site):
    app, admin, _ = site
    member, user = join(app, invitation(admin))
    anonymous = TestClient(app, base_url=ORIGIN)
    assert anonymous.post('/api/account/ingest-token').status_code == 401
    assert member.get('/api/account/ingest-token').json() == {'exists': False, 'created': None}
    created = member.post('/api/account/ingest-token').json()
    secret = created['token']
    assert created['exists'] and secret.startswith('cps_')
    assert 'token' not in member.get('/api/account/ingest-token').json(), 'the secret is shown only once'
    with account_module.Accounts.registry(app.state.accounts) as db:
        assert secret not in str(db.execute('SELECT * FROM ingest_tokens').fetchall()), 'only a hash is stored'

    def send(token, title):
        return anonymous.post('/api/ingest', headers={'Authorization': 'Bearer ' + token}, json={'papers': [{'title': title}]})
    assert send(secret, 'Member paper').status_code == 200
    assert member.get('/api/inbox').json()['total'] == 1
    assert admin.get('/api/inbox').json()['total'] == 0, 'a member token never writes to the owner library'
    assert send('cps_' + 'x' * 43, 'Guess').status_code == 401

    replaced = member.post('/api/account/ingest-token').json()['token']
    assert send(secret, 'Old').status_code == 401 and send(replaced, 'New').status_code == 200
    assert member.delete('/api/account/ingest-token').json()['exists'] is False
    assert send(replaced, 'Revoked').status_code == 401

    again = member.post('/api/account/ingest-token').json()['token']
    admin.post(f"/api/admin/accounts/{user['id']}/status", json={'status': 'disabled'})
    assert send(again, 'Disabled').status_code == 401


def test_member_login_disable_and_recovery_revoke_sessions_and_keep_library(site):
    app, admin, _ = site
    member, user = join(app,invitation(admin))
    member.post('/api/papers',json={'title':'Keep my library'})
    second = TestClient(app,base_url=ORIGIN)
    assert second.post('/api/login',json={'email':user['email'],'password':MEMBER_PASSWORD}).status_code == 200
    reset = invitation(admin)
    recovering, _ = join(app,reset)
    assert member.get('/api/papers').status_code == 401
    assert second.get('/api/papers').status_code == 401
    assert recovering.get('/api/papers').json()['total'] == 1
    assert admin.post(f"/api/admin/accounts/{user['id']}/status",json={'status':'disabled'}).status_code == 200
    assert recovering.get('/api/papers').status_code == 401
    assert second.post('/api/login',json={'email':user['email'],'password':MEMBER_PASSWORD}).status_code == 401
    assert admin.post(f"/api/admin/accounts/{user['id']}/status",json={'status':'active'}).status_code == 200
    assert recovering.get('/api/papers').status_code == 401
    assert second.post('/api/login',json={'email':user['email'],'password':MEMBER_PASSWORD}).status_code == 200


def test_account_email_and_password_change_are_authenticated_and_private(site):
    app, admin, _ = site
    member, user = join(app,invitation(admin))
    assert member.post('/api/account',json={'email':'new@example.org','current_password':'wrong'}).status_code == 401
    assert member.post('/api/account',json={'email':'new@example.org','current_password':MEMBER_PASSWORD,'password':'a-new-member-password'}).status_code == 200
    member.post('/api/logout')
    assert member.post('/api/login',json={'email':user['email'],'password':MEMBER_PASSWORD}).status_code == 401
    assert member.post('/api/login',json={'email':'new@example.org','password':'a-new-member-password'}).status_code == 200
    assert admin.post('/api/account',json={'current_password':PASSWORD,'email':'admin@example.org'}).status_code == 200
    assert member.post('/api/account',json={'email':'admin@example.org','current_password':'a-new-member-password'}).status_code == 400


def test_invitation_double_submission_only_one_wins(site):
    app, admin, _ = site
    key = token(invitation(admin))
    def accept():
        client = TestClient(app,base_url=ORIGIN)
        return client.post('/api/invitations/accept',json={'token':key,'password':MEMBER_PASSWORD}).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(lambda _:accept(),range(2))) == [200,400]


def test_email_failure_does_not_revoke_the_previous_working_link(site, monkeypatch):
    app, admin, settings = site
    settings.smtp_host = 'smtp.example.org'
    settings.smtp_from = 'corpus@example.org'
    old = invitation(admin)
    def fail(*args):
        raise account_module.HTTPException(502,'The email server could not send the invitation.')
    monkeypatch.setattr(app.state.accounts,'send_invitation',fail)
    assert admin.post('/api/admin/invitations',json={'email':'friend@example.org','delivery':'email'}).status_code == 502
    visitor = TestClient(app,base_url=ORIGIN)
    assert visitor.post('/api/invitations/inspect',json={'token':token(old)}).status_code == 200


def test_smtp_sends_the_single_use_url_with_tls(site, monkeypatch):
    app, admin, settings = site
    settings.smtp_host = 'smtp.example.org'; settings.smtp_from = 'corpus@example.org'
    settings.smtp_username = 'sender'; settings.smtp_password = 'secret'
    sent = []
    class SMTP:
        def __init__(self,**kwargs): assert kwargs['host'] == settings.smtp_host
        def __enter__(self): return self
        def __exit__(self,*args): pass
        def starttls(self,**kwargs): sent.append('tls')
        def login(self,username,password): assert (username,password) == ('sender','secret')
        def send_message(self,message): sent.append(message)
    monkeypatch.setattr(account_module.smtplib,'SMTP',SMTP)
    result = invitation(admin,delivery='email')
    assert 'url' not in result and sent[0] == 'tls'
    message = sent[1]
    assert message['To'] == 'friend@example.org' and message['From'] == 'corpus@example.org'
    assert ORIGIN+'/#invite=' in message.get_content()


def test_cross_origin_invite_and_accept_are_rejected(site):
    app, admin, _ = site
    invite = invitation(admin)
    headers = {'Origin':'https://attacker.example'}
    assert admin.post('/api/admin/invitations',headers=headers,json={'email':'other@example.org'}).status_code == 403
    visitor = TestClient(app,base_url=ORIGIN)
    assert visitor.post('/api/invitations/accept',headers=headers,json={'token':token(invite),'password':MEMBER_PASSWORD}).status_code == 403


def test_public_config_does_not_expose_private_projects(site):
    app, admin, _ = site
    admin.post('/api/topics',json={'id':'private-project','label':'Secret project'})
    visitor = TestClient(app,base_url=ORIGIN)
    assert visitor.get('/api/config').json()['fields'] == []
    assert visitor.get('/api/config?email=friend@example.org').json()['fields'] == []


def test_request_scope_does_not_leak_between_parallel_accounts(site):
    app, admin, _ = site
    alice,_ = join(app,invitation(admin,'alice@example.org'))
    bob,_ = join(app,invitation(admin,'bob@example.org'))
    alice.post('/api/papers',json={'title':'Alice paper'})
    bob.post('/api/papers',json={'title':'Bob paper'})
    def read(item):
        client,title = item
        for _ in range(8):
            assert client.get('/api/papers').json()['papers'][0]['title'] == title
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(read,[(alice,'Alice paper'),(bob,'Bob paper')]))


def test_member_passkeys_sign_in_to_their_library_and_cannot_cross_accounts(site):
    app, admin, _ = site
    member, user = join(app,invitation(admin))
    authenticator = Authenticator()
    headers = {'Origin':ORIGIN}
    options = member.post('/api/passkeys/register/options',headers=headers,json={'password':MEMBER_PASSWORD,'name':'Friend key'}).json()
    response = member.post('/api/passkeys/register/verify',headers=headers,json={
        'challenge_id':options['challenge_id'],'credential':authenticator.registration(options['options'])})
    assert response.status_code == 200, response.text
    assert admin.get('/api/passkeys').json()['passkeys'] == []
    member.post('/api/logout')
    visitor = TestClient(app,base_url=ORIGIN)
    assert visitor.get('/api/config?email=friend@example.org').json()['passkeys']['registered']
    challenge = visitor.post('/api/passkeys/authenticate/options?email=friend@example.org',headers=headers).json()
    body = {'challenge_id':challenge['challenge_id'],'credential':authenticator.assertion(challenge['options'])}
    # A challenge cannot be consumed while selecting another library.
    assert visitor.post('/api/passkeys/authenticate/verify',headers=headers,json=body).status_code == 400
    challenge = visitor.post('/api/passkeys/authenticate/options?email=friend@example.org',headers=headers).json()
    body = {'challenge_id':challenge['challenge_id'],'credential':authenticator.assertion(challenge['options'])}
    response = visitor.post('/api/passkeys/authenticate/verify?email=friend@example.org',headers=headers,json=body)
    assert response.status_code == 200, response.text
    assert response.json()['user']['id'] == user['id']
    assert visitor.get('/api/admin/accounts').status_code == 403
    assert visitor.get('/api/passkeys').json()['passkeys'][0]['name'] == 'Friend key'


def test_accounts_and_pending_invitations_survive_restart(tmp_path):
    settings = Settings(data_dir=tmp_path,password=PASSWORD,ingest_token='owner-ingest',pdf_jobs=False,public_origin=ORIGIN)
    app = create_app(settings)
    with TestClient(app,base_url=ORIGIN) as admin:
        admin.post('/api/login',json={'password':PASSWORD})
        member,user = join(app,invitation(admin))
        member.post('/api/papers',json={'title':'Survives a restart'})
        pending = invitation(admin,'second@example.org')
        old_cookie = member.cookies.get('corpus_session')
    restarted = create_app(settings)
    with TestClient(restarted,base_url=ORIGIN) as member:
        member.cookies.set('corpus_session',old_cookie)
        assert member.get('/api/papers').status_code == 401
        assert member.post('/api/login',json={'email':user['email'],'password':MEMBER_PASSWORD}).status_code == 200
        assert member.get('/api/papers').json()['total'] == 1
        visitor = TestClient(restarted,base_url=ORIGIN)
        assert visitor.post('/api/invitations/inspect',json={'token':token(pending)}).status_code == 200
        assert visitor.post('/api/invitations/accept',json={'token':token(pending),'password':MEMBER_PASSWORD}).status_code == 200


def test_background_workers_use_concrete_member_settings_and_resume_after_enable(tmp_path,monkeypatch):
    from corpus import app as app_module
    started = []
    async def worker(settings,stop):
        started.append(settings.database)
        await stop.wait()
    monkeypatch.setattr(app_module,'worker',worker)
    settings = Settings(data_dir=tmp_path,password=PASSWORD,ingest_token='owner-ingest',pdf_jobs=True,
                        venue_checks=False,public_origin=ORIGIN)
    app = create_app(settings)
    with TestClient(app,base_url=ORIGIN) as admin:
        admin.post('/api/login',json={'password':PASSWORD})
        member,user = join(app,invitation(admin))
        member_database = app.state.accounts.library(user['id']).database
        assert settings.database in started and member_database in started
        assert admin.post(f"/api/admin/accounts/{user['id']}/status",json={'status':'disabled'}).status_code == 200
    started.clear()
    restarted = create_app(settings)
    with TestClient(restarted,base_url=ORIGIN) as admin:
        admin.post('/api/login',json={'password':PASSWORD})
        assert started == [settings.database]
        assert admin.post(f"/api/admin/accounts/{user['id']}/status",json={'status':'active'}).status_code == 200
        assert member_database in started


def test_overlapping_resends_leave_one_valid_invitation(site):
    app,admin,_ = site
    def create(_):
        return app.state.accounts.create_invite('friend@example.org',ORIGIN)
    with ThreadPoolExecutor(max_workers=2) as pool:
        invites = list(pool.map(create,range(2)))
    visitor = TestClient(app,base_url=ORIGIN)
    statuses = [visitor.post('/api/invitations/inspect',json={'token':token(item)}).status_code for item in invites]
    assert sorted(statuses) == [200,400]


def test_resend_phone_setup_requires_admin_and_never_returns_key(site,monkeypatch):
    import io,stat
    app,admin,settings = site
    member,_ = join(app,invitation(admin))
    visitor = TestClient(app,base_url=ORIGIN)
    key = 're_a_private_setup_test_key_12345'
    assert visitor.post('/api/admin/mail/resend',json={'api_key':key}).status_code == 401
    assert member.post('/api/admin/mail/resend',json={'api_key':key}).status_code == 403
    assert admin.post('/api/admin/mail/resend',headers={'Origin':'https://attacker.example'},json={'api_key':key}).status_code == 403
    assert admin.post('/api/admin/mail/resend',json={'api_key':'invalid'}).status_code == 400
    def validate(request,timeout):
        assert request.full_url == 'https://api.resend.com/domains'
        assert request.get_header('Authorization') == 'Bearer '+key
        return io.BytesIO(b'{"data":[]}')
    monkeypatch.setattr(account_module.urllib.request,'urlopen',validate)
    response = admin.post('/api/admin/mail/resend',json={'api_key':key})
    assert response.status_code == 200 and response.json() == {'saved':True}
    assert key not in response.text
    path = settings.data_dir/'mail-setup'/'resend-key'
    assert path.read_text().strip() == key
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    data = admin.get('/api/admin/accounts')
    assert data.json()['mail_setup_pending'] and key not in data.text
    assert admin.get('/api/admin/mail/resend').status_code == 405


def test_resend_setup_rejects_sending_only_key_without_storing_it(site,monkeypatch):
    import urllib.error
    app,admin,settings = site
    def deny(request,timeout):
        raise urllib.error.HTTPError(request.full_url,403,'Forbidden',{},None)
    monkeypatch.setattr(account_module.urllib.request,'urlopen',deny)
    response = admin.post('/api/admin/mail/resend',json={'api_key':'re_sending_only_key_12345'})
    assert response.status_code == 400 and 'Full access' in response.json()['detail']
    assert not (settings.data_dir/'mail-setup'/'resend-key').exists()


def test_revoking_the_last_link_forgets_an_unused_invitation(site):
    app, admin, settings = site
    first = invitation(admin, 'gone@example.org')
    assert admin.post(f"/api/admin/invitations/{first['id']}/revoke").json() == {'revoked': True, 'removed': True}
    listing = admin.get('/api/admin/accounts').json()
    assert 'gone@example.org' not in [user['email'] for user in listing['users']] and not listing['invitations']
    # People who set up an account are never removed, and can be invited again by email.
    member, user = join(app, invitation(admin, 'kept@example.org'))
    reset = invitation(admin, 'kept@example.org')
    assert admin.post(f"/api/admin/invitations/{reset['id']}/revoke").json()['removed'] is False
    assert admin.post(f"/api/admin/accounts/{user['id']}/remove").status_code == 400
    # An expired invitation can be removed by hand.
    stale = invitation(admin, 'stale@example.org')
    with app.state.accounts.registry() as db:
        db.execute('UPDATE invitations SET expires=0 WHERE id=?', (stale['id'],))
        stale_user = db.execute("SELECT id FROM users WHERE email='stale@example.org'").fetchone()['id']
    assert admin.post(f'/api/admin/accounts/{stale_user}/remove').json() == {'removed': True}
    assert [u['email'] for u in admin.get('/api/admin/accounts').json()['users']] == [None, 'kept@example.org']
    assert member.post(f'/api/admin/accounts/{stale_user}/remove').status_code == 403


def test_service_keys_are_write_only_and_override_the_environment(site, monkeypatch):
    app, admin, settings = site
    status = admin.get('/api/admin/services').json()
    assert status['settings']['claude_oauth_token'] == {'set': False, 'source': None}
    assert status['settings']['ai_daily_limit'] == {'value': 30, 'source': 'environment', 'default': 30}
    assert status['owner_backend'] is None
    secret = 'sk-ant-oat01-admin-page-token'
    response = admin.put('/api/admin/services', json={'claude_oauth_token': secret, 'ai_daily_limit': 5, 's2_api_key': 's2-key-12345'})
    assert response.status_code == 200 and secret not in response.text
    assert response.json()['settings']['claude_oauth_token'] == {'set': True, 'source': 'admin'}
    assert response.json()['owner_backend'] == 'cli'
    assert settings.claude_oauth_token == secret and settings.ai_daily_limit == 5 and settings.s2_api_key == 's2-key-12345'
    path = settings.data_dir / 'service-config.json'
    assert path.stat().st_mode & 0o777 == 0o600
    assert admin.put('/api/admin/services', json={'ai_effort': 'low'}).json()['settings']['ai_effort']['value'] == 'low'
    assert settings.ai_effort == 'low'
    for bad in ({'ai_effort': 'extreme'}, {'ai_model': 'gpt-5'}, {'claude_bin': '/tmp/x'}, {'ai_daily_limit': -1}, {'anthropic_api_key': 'has space inside'}):
        assert admin.put('/api/admin/services', json=bad).status_code == 400
    assert admin.put('/api/admin/services', json={'claude_oauth_token': None}).json()['settings']['claude_oauth_token']['set'] is False
    assert settings.claude_oauth_token == '' and settings.ai_daily_limit == 5
    member, _ = join(app, invitation(admin))
    assert member.get('/api/admin/services').status_code == 403
    assert member.put('/api/admin/services', json={'ai_daily_limit': 100}).status_code == 403


def test_claude_is_switched_per_account(site):
    from corpus import ai_review
    app, admin, settings = site
    admin.put('/api/admin/services', json={'claude_oauth_token': 'sk-ant-oat01-token', 'anthropic_api_key': 'sk-ant-api-key'})
    member, user = join(app, invitation(admin))
    library = app.state.accounts.library(user['id'])
    accounts = {u['id']: u['ai'] for u in admin.get('/api/admin/accounts').json()['users']}
    assert accounts == {'owner': True, user['id']: False}
    assert ai_review.backend(settings) == 'api' and ai_review.backend(library) is None
    assert member.get('/api/config').json()['ai_review']['enabled'] is False
    assert admin.post(f"/api/admin/accounts/{user['id']}/ai", json={'enabled': True}).json() == {'ai': True}
    assert ai_review.backend(library) == 'api'
    assert member.get('/api/config').json()['ai_review']['enabled'] is True
    # Without an API key, a member never falls back to the owner's subscription.
    admin.put('/api/admin/services', json={'anthropic_api_key': None})
    assert ai_review.backend(library) is None and ai_review.backend(settings) == 'cli'
    assert admin.post('/api/admin/accounts/owner/ai', json={'enabled': False}).status_code == 200
    assert ai_review.backend(settings) is None
    assert member.post('/api/admin/accounts/owner/ai', json={'enabled': True}).status_code == 403


def test_library_api_key_uses_its_own_account_and_can_be_rotated(site):
    app, admin, _ = site
    member, user = join(app, invitation(admin))
    assert member.get('/api/account/api-key').json() == {'exists': False, 'created': None}
    secret = member.post('/api/account/api-key').json()['token']
    headers = {'Authorization': f'Bearer {secret}'}
    assert 'token' not in member.get('/api/account/api-key').json()
    with app.state.accounts.registry() as db:
        stored = db.execute('SELECT token_hash FROM library_api_keys WHERE user_id=?', (user['id'],)).fetchone()[0]
        assert stored == hashlib.sha256(secret.encode()).hexdigest()

    # The bearer key chooses the library even when an owner cookie is present.
    topic = {'id': 'member-topic', 'label': 'Member topic', 'description': 'Private brief'}
    assert admin.post('/api/topics', headers=headers, json=topic).json()['topic']['id'] == topic['id']
    assert any(t['id'] == topic['id'] for t in admin.get('/api/topics', headers=headers).json()['topics'])
    assert all(t['id'] != topic['id'] for t in admin.get('/api/topics').json()['topics'])
    assert admin.get('/api/admin/accounts', headers=headers).status_code == 403
    assert admin.post('/api/account/api-key', headers=headers).status_code == 403
    assert admin.post('/api/sql', headers=headers, json={'sql': 'SELECT 1'}).status_code == 403
    assert admin.post('/api/smart-lists', headers=headers, json={'name': 'SQL', 'kind': 'sql', 'query': 'SELECT 1'}).status_code == 403

    ingest = member.post('/api/account/ingest-token').json()['token']
    assert admin.get('/api/topics', headers={'Authorization': f'Bearer {ingest}'}).status_code == 401
    assert member.post('/api/account/api-key').json()['token'] != secret
    assert admin.get('/api/topics', headers=headers).status_code == 401
    latest = member.post('/api/account/api-key').json()['token']
    latest_headers = {'Authorization': f'Bearer {latest}'}
    assert member.get('/api/topics', headers=latest_headers).status_code == 200
    assert member.delete('/api/account/api-key').json()['exists'] is False
    assert member.get('/api/topics', headers=latest_headers).status_code == 401
    active_key = member.post('/api/account/api-key').json()['token']
    assert admin.post(f"/api/admin/accounts/{user['id']}/status", json={'status': 'disabled'}).status_code == 200
    assert member.get('/api/topics', headers={'Authorization': f'Bearer {active_key}'}).status_code == 401


def test_mcp_library_workflow(site, monkeypatch):
    app, admin, settings = site
    key = admin.post('/api/account/api-key').json()['token']
    agent = TestClient(app, base_url=ORIGIN, headers={
        'Accept': 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-11-25',
        'Authorization': f'Bearer {key}',
    })

    def rpc(method, params):
        return agent.post('/mcp', json={'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params})

    def call(name, **arguments):
        response = rpc('tools/call', {'name': name, 'arguments': arguments})
        assert response.status_code == 200, response.text
        result = response.json()['result']
        assert not result['isError'], result['content']
        return result['structuredContent']

    assert admin.post('/mcp', json={}).status_code == 401
    assert agent.post('/mcp', headers={'Origin': 'https://elsewhere.example'}, json={}).status_code == 403
    init = rpc('initialize', {
        'protocolVersion': '2025-11-25', 'capabilities': {}, 'clientInfo': {'name': 'test', 'version': '1'},
    }).json()['result']
    assert init['serverInfo']['name'] == 'Corpus'
    names = {tool['name'] for tool in rpc('tools/list', {}).json()['result']['tools']}
    discovery = agent.get('/api/agent').json()
    assert names == set(discovery['actions'])
    assert all('/api/admin' not in item['path'] for item in discovery['actions'].values())

    call('save_topic', body={'id': 'calibration', 'label': 'Calibration', 'description': 'Calibration under shift'})
    edited = call('save_topic', body={'id': 'calibration', 'relevance_criteria': 'Compare held-out error'})['topic']
    assert edited['description'] == 'Calibration under shift'
    assert edited['relevance_criteria'] == 'Compare held-out error'

    draft = {'title': 'Calibration benchmarks under covariate shift', 'authors': ['A. Researcher'],
             'abstract': 'We evaluate calibration benchmarks under covariate shift.', 'field': 'calibration',
             'artifacts': [{'kind': 'pdf', 'url': 'https://files.example/paper.pdf'}]}
    run = call('suggest_papers', body={'papers': [draft], 'query': 'calibration under shift'})
    paper_id = run['results'][0]['id']
    assert run['queued'] == 1
    assert call('search_papers', q='topic:calibration')['total'] == 0
    pending = call('list_inbox', field='calibration', run_id=run['run_id'])
    assert [p['id'] for p in pending['papers']] == [paper_id]
    assert call('list_inbox', run_id=run['run_id'] + 1)['total'] == 0

    assessment = call('save_assessment', body={
        'id': paper_id, 'expected_assessment_id': None, 'stage': 'abstract', 'priority': 'medium',
        'role': 'evaluation', 'confidence': 'moderate', 'explanation': 'The abstract compares calibration under shift.',
    })['assessment']
    assert assessment['assessor'] == 'library-agent'
    call('decide_inbox', body={'id': paper_id, 'action': 'approve', 'assessment_id': assessment['id']})
    assert call('search_papers', facets={'field': ['calibration']})['total'] == 1
    paper = call('get_paper', id=paper_id)
    artifact = paper['artifacts'][0]
    fixture = pdf_bytes()
    monkeypatch.setattr(sources, 'safe_download', lambda url, max_bytes: fixture)
    with connection(settings, True) as db:
        row = dict(db.execute('SELECT * FROM artifacts WHERE id=?', (artifact['id'],)).fetchone())
    jobs.fetch_one(settings, row)
    assert 'posterior collapse' in call('read_pdf_page', id=artifact['id'])['text'].lower()

    imports = call('capture_papers', body={'projects': ['calibration'], 'papers': [
        {'title': 'Measuring quantile calibration with bootstrap resampling', 'authors': ['B. Researcher']},
    ]})
    assert imports['added'] == 1
    assert call('search_papers', q='topic:calibration')['total'] == 2
    assert call('export_papers', body={'format': 'bibtex', 'scope': 'all'})['count'] == 2
    admin.delete('/api/account/api-key')
    assert rpc('tools/list', {}).status_code == 401
