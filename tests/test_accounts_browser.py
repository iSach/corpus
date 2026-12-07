"""A real browser follows the admin invitation and member onboarding flow."""
import pytest
from playwright.sync_api import expect

from corpus.config import Settings
from helpers import open_page, serve

PASSWORD = 'browser-admin-password'


@pytest.fixture
def account_site(tmp_path):
    with serve(lambda origin: Settings(data_dir=tmp_path, password=PASSWORD, pdf_jobs=False, public_origin=origin)) as origin:
        yield origin


def test_admin_invites_friend_who_sets_password_and_gets_private_library(account_site, browser, tmp_path):
    with open_page(browser) as admin, open_page(browser, 390, 844) as friend:
        admin.goto(account_site)
        admin.locator('#password').fill(PASSWORD)
        admin.get_by_role('button',name='ENTER',exact=True).click()
        admin.get_by_role('button',name='ADMIN',exact=True).click()
        expect(admin.get_by_role('heading',name='People & services')).to_be_visible()
        # The credential handoff works from a phone without showing the key.
        admin.set_viewport_size({'width':390,'height':844})
        admin.route('**/api/admin/mail/resend', lambda route: route.fulfill(status=200,content_type='application/json',body='{"saved":true}'))
        key_input = admin.get_by_label('RESEND API KEY',exact=True)
        assert key_input.get_attribute('type') == 'password'
        key_input.fill('re_browser_setup_test_key')
        admin.get_by_role('button',name='SAVE RESEND KEY',exact=True).click()
        expect(key_input).to_have_value('')
        expect(admin.get_by_text('Your Resend key is saved securely.',exact=False)).to_be_visible()
        admin.set_viewport_size({'width':1440,'height':900})
        admin.get_by_label('FRIEND’S EMAIL').fill('friend@example.org')
        admin.get_by_role('button',name='CREATE INVITATION LINK',exact=True).click()
        link = admin.get_by_role('textbox',name='Invitation link')
        expect(link).to_be_visible()
        url = link.input_value()
        assert '#invite=' in url
        assert 'mailto:friend%40example.org' in admin.get_by_role('link',name='OPEN IN EMAIL APP').get_attribute('href')
        admin.screenshot(path=str(tmp_path/'admin.png'))
        friend.goto(url)
        expect(friend.get_by_role('heading',name='Your research library awaits')).to_be_visible()
        assert '#invite=' not in friend.url
        friend.get_by_label('PASSWORD',exact=True).fill('friend-private-password')
        friend.get_by_label('CONFIRM PASSWORD',exact=True).fill('a-different-password')
        friend.get_by_role('button',name='CREATE MY ACCOUNT',exact=True).click()
        expect(friend.get_by_role('alert')).to_contain_text('passwords do not match')
        friend.get_by_label('CONFIRM PASSWORD',exact=True).fill('friend-private-password')
        friend.get_by_role('button',name='CREATE MY ACCOUNT',exact=True).click()
        expect(friend.get_by_role('button',name='LOG OUT',exact=True)).to_be_visible()
        expect(friend.get_by_role('button',name='ADMIN',exact=True)).to_have_count(0)
        assert friend.request.get(account_site+'/api/papers').json()['total'] == 0
        friend.get_by_role('button',name='ACCOUNT',exact=True).click()
        expect(friend.get_by_label('EMAIL',exact=True)).to_have_value('friend@example.org')
        friend.get_by_role('button',name='LOG OUT',exact=True).click()
        expect(friend.get_by_label('EMAIL',exact=True)).to_have_value('friend@example.org')
        friend.locator('#password').fill('friend-private-password')
        friend.get_by_role('button',name='ENTER',exact=True).click()
        expect(friend.get_by_role('heading',name='Your account')).to_be_visible()
        friend.get_by_role('button',name='GENERATE TOKEN',exact=True).click()
        secret = friend.locator('#ingest-token-value').input_value()
        assert secret.startswith('cps_')
        saved = friend.request.post(account_site+'/api/ingest',headers={'Authorization':'Bearer '+secret},data={'papers':[{'title':'Saved from the extension'}]})
        assert saved.json()['queued'] == 1
        friend.once('dialog', lambda dialog: dialog.accept())
        friend.get_by_role('button',name='REVOKE',exact=True).click()
        expect(friend.get_by_role('button',name='GENERATE TOKEN',exact=True)).to_be_visible()
        expect(friend.get_by_role('heading', name='API access')).to_be_visible()
        expect(friend.get_by_text(account_site + '/mcp', exact=True)).to_be_visible()
        friend.get_by_role('button', name='GENERATE KEY', exact=True).click()
        key = friend.get_by_role('textbox', name='API key', exact=True).input_value()
        assert key.startswith('cpa_')
        headers = {'Authorization': 'Bearer ' + key}
        assert friend.request.post(account_site + '/api/topics', headers=headers,
                                   data={'id': 'from-agent', 'label': 'From agent'}).ok
        friend.reload()
        expect(friend.get_by_role('textbox', name='API key', exact=True)).to_have_count(0)
        friend.once('dialog', lambda dialog: dialog.accept())
        friend.get_by_role('button', name='REVOKE KEY', exact=True).click()
        expect(friend.get_by_role('button', name='GENERATE KEY', exact=True)).to_be_visible()
        assert friend.request.get(account_site + '/api/topics', headers=headers).status == 401
        expect(friend.get_by_role('heading',name='Passkeys')).to_be_visible()
        friend.get_by_label('THEME').select_option('oled')
        assert friend.locator('html').get_attribute('data-theme') == 'oled'
        friend.reload()
        assert friend.locator('html').get_attribute('data-theme') == 'oled'
        expect(friend.get_by_label('THEME')).to_have_value('oled')
        friend.get_by_label('THEME').select_option('midnight')
        assert friend.locator('html').get_attribute('data-theme') == 'midnight'
        admin.reload()
        expect(admin.locator('.account-row').filter(has_text='friend@example.org').first).to_contain_text('Active')
        admin.get_by_role('button',name='PASSWORD RESET LINK',exact=True).click()
        expect(admin.get_by_role('textbox',name='Invitation link')).to_be_visible()
        friend.goto(url)
        expect(friend.get_by_role('alert')).to_contain_text('invalid, expired, or already used')




def test_sharing_dialog_and_read_only_library_work_on_desktop_and_mobile(account_site, browser):
    with open_page(browser) as owner, open_page(browser) as friend:
        owner.goto(account_site)
        owner.locator('#password').fill(PASSWORD)
        owner.get_by_role('button', name='ENTER', exact=True).click()
        expect(owner.get_by_role('button', name='Share', exact=True)).to_be_visible()

        invite = owner.request.post(account_site + '/api/admin/invitations',
                                    data={'email': 'friend@example.org', 'delivery': 'link'}).json()
        friend.goto(invite['url'])
        friend.get_by_label('PASSWORD', exact=True).fill('friend-private-password')
        friend.get_by_label('CONFIRM PASSWORD', exact=True).fill('friend-private-password')
        friend.get_by_role('button', name='CREATE MY ACCOUNT', exact=True).click()
        expect(friend.get_by_role('button', name='Share', exact=True)).to_be_visible()
        expect(friend.get_by_role('navigation', name='Shared with me')).to_have_count(0)

        for topic, label in (('shared', 'Shared methods'), ('private', 'Private work')):
            assert owner.request.post(account_site + '/api/topics', data={'id': topic, 'label': label}).ok
        assert owner.request.post(account_site + '/api/papers', data={
            'title': 'A shared result in machine learning', 'projects': ['shared', 'private'],
            'abstract': 'The public abstract describes a new measurement.', 'notes': 'Private analysis',
            'canonical_url': 'https://example.org/shared', 'authors': ['Fixture Author'],
            'doi': '10.5555/corpus-browser-sharing'
        }).ok
        assert owner.request.post(account_site + '/api/papers', data={
            'title': 'A private baseline paper', 'projects': ['private']
        }).ok
        owner.reload()
        owner.get_by_role('button', name='Share', exact=True).press('Enter')
        dialog = owner.get_by_role('dialog', name='Share your library')
        email = dialog.get_by_label('Sign-in email')
        expect(email).to_be_focused()
        email.fill('friend@example.org')
        expect(dialog.get_by_role('radio', name='Selected projects')).to_be_checked()
        dialog.get_by_role('checkbox', name='Shared methods').check()
        dialog.get_by_role('button', name='Share', exact=True).click()
        edit = dialog.get_by_role('button', name='Edit access for friend@example.org')
        expect(edit).to_be_visible()

        friend.reload()
        nav = friend.get_by_role('navigation', name='Shared with me')
        nav.get_by_role('link', name='Administrator’s library').click()
        expect(friend.get_by_text('Read only')).to_be_visible()
        expect(friend.get_by_role('combobox', name='Shared project').locator('option')).to_have_count(2)
        search = friend.get_by_role('searchbox', name='Search shared library')
        search.fill('Private analysis')
        expect(friend.get_by_text('No shared papers match.')).to_be_visible()
        search.fill('new measurement')
        result = friend.get_by_role('link', name='A shared result in machine learning', exact=False)
        result.click()
        expect(friend.get_by_role('heading', name='A shared result in machine learning')).to_be_visible()
        expect(friend.get_by_role('link', name='Paper ↗')).to_have_attribute('href', 'https://example.org/shared')
        expect(friend.get_by_text('Private analysis', exact=True)).to_have_count(0)
        expect(friend.get_by_role('option', name='Private work')).to_have_count(0)
        expect(friend.get_by_role('button', name='EDIT', exact=True)).to_have_count(0)
        expect(friend.get_by_role('button', name='SQL', exact=True)).to_have_count(0)

        friend.set_viewport_size({'width': 390, 'height': 844})
        friend.reload()
        expect(friend.get_by_role('heading', name='A shared result in machine learning')).to_be_visible()
        friend.get_by_role('button', name='Back to shared papers').click()
        expect(result).to_be_visible()
        expect(nav).to_be_visible()

        edit.click()
        dialog.get_by_role('radio', name='Entire library').check()
        expect(dialog.get_by_text('Includes Unfiled and future projects.')).to_be_visible()
        dialog.get_by_role('button', name='Save changes').click()
        expect(dialog.get_by_text('Entire library', exact=True)).to_be_visible()
        friend.reload()
        expect(friend.get_by_role('link', name='A private baseline paper')).to_be_visible()

        edit.click()
        dialog.get_by_role('button', name='Remove access').click()
        dialog.get_by_role('button', name='Remove access').click()
        expect(edit).to_have_count(0)
        dialog.get_by_role('button', name='Close sharing').click()
        expect(owner.get_by_role('button', name='Share', exact=True)).to_be_focused()
        friend.reload()
        expect(friend.get_by_text('This shared library is unavailable')).to_be_visible()
        expect(nav).to_have_count(0)
        friend.get_by_role('link', name='Library', exact=True).click()
        assert friend.request.get(account_site + '/api/papers').json()['total'] == 0


def test_admin_sets_claude_keys_and_switches_people(account_site, browser, tmp_path):
    with open_page(browser) as admin:
        admin.goto(account_site)
        admin.locator('#password').fill(PASSWORD)
        admin.get_by_role('button',name='ENTER',exact=True).click()
        # Claude's keys and settings live on the Claude page, which the administrator always sees.
        admin.get_by_role('link',name='Claude',exact=True).click()
        expect(admin.get_by_text('Claude reviews are off for your library',exact=False)).to_be_visible()
        token = admin.get_by_label('CLAUDE SUBSCRIPTION TOKEN',exact=True)
        assert token.get_attribute('type') == 'password'
        token.fill('sk-ant-oat01-browser-token')
        token.press('Enter')
        expect(admin.get_by_text('Your library is reviewed with your Claude subscription',exact=False)).to_be_visible()
        expect(token).to_have_value('')
        assert 'sk-ant-oat01' not in admin.content()
        admin.get_by_label('REVIEWS PER DAY (0: NO LIMIT)',exact=True).fill('5')
        admin.get_by_label('EFFORT',exact=True).select_option('medium')
        admin.get_by_role('button',name='SAVE CLAUDE SETTINGS',exact=True).click()
        expect(admin.get_by_role('button',name='USE SERVER DEFAULTS',exact=True)).to_be_visible()
        saved = admin.request.get(account_site+'/api/admin/services').json()['settings']
        assert saved['ai_daily_limit']['value'] == 5 and saved['ai_effort']['value'] == 'medium'
        expect(admin.locator('.claude-facts')).to_contain_text('medium effort')
        admin.get_by_role('button',name='ADMIN',exact=True).click()
        expect(admin.get_by_role('link',name='Claude page',exact=True)).to_be_visible()
        expect(admin.get_by_role('button',name='CLAUDE: ON',exact=True)).to_be_visible()
        admin.get_by_role('button',name='CLAUDE: ON',exact=True).click()
        expect(admin.get_by_role('button',name='CLAUDE: OFF',exact=True)).to_be_visible()
        # Revoking the only link of someone who never joined removes them from People.
        admin.get_by_label('FRIEND’S EMAIL').fill('maybe@example.org')
        admin.get_by_role('button',name='CREATE INVITATION LINK',exact=True).click()
        expect(admin.get_by_text('Invited · waiting for setup')).to_be_visible()
        admin.get_by_role('button',name='REVOKE',exact=True).click()
        expect(admin.get_by_text('Invited · waiting for setup')).to_have_count(0)
        expect(admin.get_by_text('No pending invitations.')).to_be_visible()
        admin.screenshot(path=str(tmp_path/'services.png'), full_page=True)
