'use strict';

window.CorpusSharing = function ({ h, api, render, toast, fields, topicIcon, authorsToText, openView, viewUrl }) {
  let received = [];
  let sent = [];
  let listingRequest = 0;
  let dialog = null;
  let form = null;
  let view = null;
  const pageSize = 50;
  const libraryName = account => `${account.email || 'Administrator'}’s library`;
  const apiPath = owner => `/api/shared/${encodeURIComponent(owner)}`;
  const sharePath = recipient => `/api/shares/${encodeURIComponent(recipient)}`;

  async function refresh() {
    const request = ++listingRequest;
    const data = await api('/api/shares');
    if (request !== listingRequest) return;
    received = data.received;
    sent = data.sent;
    render();
  }

  function peopleIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.9m-3-13a4 4 0 0 1 0 7.8M13 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-width', '1.6');
    svg.appendChild(path);
    return svg;
  }

  function navigation(mobile = false) {
    if (!received.length) return null;
    return h('nav', { class: `facet-section sharing-nav${mobile ? ' sharing-nav-mobile' : ''}`, ariaLabel: 'Shared with me' },
      h('div', { class: 'facet-title' }, peopleIcon(), 'Shared with me'),
      ...received.map(owner => h('a', {
        href: viewUrl(owner.id),
        ariaCurrent: view?.ownerId === owner.id ? 'page' : null,
        onclick: event => { event.preventDefault(); openView(owner.id); }
      }, libraryName(owner)))
    );
  }

  function editShare(share = null) {
    Object.assign(form, {
      recipient: share?.id || '', email: share?.email || '',
      mode: share && share.projects === null ? 'all' : 'selected',
      projects: new Set(share?.projects || []), confirm: false, error: ''
    });
  }

  function renderDialog(focusId) {
    const current = form;
    const topics = fields();
    const scope = (value, label) => h('label', { class: 'sharing-choice' },
      h('input', { type: 'radio', name: 'share-scope', id: `share-${value}`, value,
        checked: current.mode === value, onchange: () => { current.mode = value; renderDialog(`share-${value}`); } }), label);
    const saving = async action => {
      current.busy = true;
      current.error = '';
      renderDialog();
      try {
        await action();
      } catch (error) {
        current.error = error.message;
        current.busy = false;
        if (form === current) renderDialog(current.recipient ? 'share-selected' : 'share-email');
        return;
      }
      if (form === current) {
        editShare();
        await loadDialog(current);
      } else {
        refresh().catch(() => {});
      }
    };
    const settings = h('form', { onsubmit: event => {
      event.preventDefault();
      const body = { mode: current.mode, projects: [...current.projects], email: current.email };
      saving(async () => {
        await api(current.recipient ? sharePath(current.recipient) : '/api/shares', {
          method: current.recipient ? 'PUT' : 'POST', body
        });
        toast(current.recipient ? 'Sharing updated' : 'Library shared');
      });
    } }, h('fieldset', { class: 'sharing-fields', disabled: current.busy },
      h('legend', null, current.recipient ? 'Edit read-only access' : 'Give someone read-only access'),
      h('label', { for: 'share-email' }, 'Sign-in email'),
      h('input', { id: 'share-email', class: 'input', type: 'email', required: true,
        placeholder: 'friend@example.org', maxlength: 254, value: current.email, readonly: Boolean(current.recipient),
        oninput: event => { current.email = event.target.value; } }),
      h('div', { class: 'sharing-scopes' }, scope('selected', 'Selected projects'), scope('all', 'Entire library')),
      current.mode === 'all'
        ? h('p', { class: 'soft' }, 'Includes Unfiled and future projects.')
        : h('div', { class: 'sharing-projects', role: 'group', ariaLabel: 'Projects to share' },
          topics.map(topic => h('label', { class: 'sharing-choice' },
            h('input', { type: 'checkbox', checked: current.projects.has(topic.id), onchange: event => {
              if (event.target.checked) current.projects.add(topic.id);
              else current.projects.delete(topic.id);
              dialog.querySelector('#share-save').disabled = !current.projects.size;
            } }), topicIcon(topic), topic.label))),
      current.error ? h('p', { role: 'alert', class: 'error-text' }, current.error) : null,
      h('div', { class: 'sharing-actions' },
        h('button', { id: 'share-save', class: 'btn btn-primary', type: 'submit',
          disabled: current.mode === 'selected' && !current.projects.size }, current.recipient ? 'Save changes' : 'Share'),
        current.recipient && !current.confirm ? h('button', { class: 'btn', type: 'button', onclick: () => {
          editShare(); renderDialog('share-email');
        } }, 'Cancel edit') : null
      ),
      current.recipient ? current.confirm
        ? h('div', { class: 'sharing-confirm' },
          h('p', null, `Remove access for ${current.email}?`),
          h('div', { class: 'sharing-actions' },
            h('button', { id: 'share-confirm', class: 'btn btn-danger', type: 'button',
              onclick: () => saving(async () => {
                await api(sharePath(current.recipient), { method: 'DELETE' });
                toast('Access removed');
              }) }, 'Remove access'),
            h('button', { class: 'btn', type: 'button', onclick: () => {
              current.confirm = false; renderDialog('share-revoke');
            } }, 'Keep access')))
        : h('button', { id: 'share-revoke', class: 'btn btn-quiet btn-danger', type: 'button',
          onclick: () => { current.confirm = true; renderDialog('share-confirm'); } }, 'Remove access')
        : null
    ));

    dialog.replaceChildren(
      h('header', { class: 'sharing-heading' }, h('h2', { id: 'sharing-title' }, 'Share your library'),
        h('button', { id: 'close-sharing', class: 'icon-button', type: 'button', ariaLabel: 'Close sharing',
          onclick: () => dialog.close() }, '×')),
      current.loading ? h('p', { role: 'status' }, 'Loading sharing…') : current.loadError
        ? h('div', null, h('p', { role: 'alert', class: 'error-text' }, current.loadError),
          h('button', { id: 'sharing-retry', class: 'btn', type: 'button', onclick: () => loadDialog(current) }, 'Retry'))
        : h('div', null, settings, sent.length ? h('section', { class: 'sharing-sent' }, h('h3', null, 'People with access'),
          ...sent.map(share => {
            const labels = share.projects?.map(id => topics.find(topic => topic.id === id)?.label || id);
            const description = labels ? labels.join(', ') : 'Entire library';
            return h('div', { class: 'sharing-sent-row' },
              h('div', null, h('strong', null, share.email || 'Administrator'),
                h('div', { class: 'soft' }, description, share.status === 'disabled' ? ' · Account disabled' : '')),
              h('button', { class: 'btn', type: 'button', ariaLabel: `Edit access for ${share.email || 'Administrator'}`,
                disabled: current.busy, onclick: () => { editShare(share); renderDialog('share-email'); } }, 'Edit'));
          })) : null)
    );
    if (focusId) document.getElementById(focusId)?.focus();
  }

  async function loadDialog(current) {
    current.loading = true;
    current.loadError = '';
    renderDialog('close-sharing');
    try {
      await refresh();
    } catch (error) {
      current.loadError = error.message;
    } finally {
      current.loading = false;
      current.busy = false;
      if (form === current) renderDialog(current.loadError ? 'sharing-retry' : 'share-email');
    }
  }

  function manage() {
    const modal = h('dialog', { class: 'sharing-dialog', 'aria-labelledby': 'sharing-title' });
    dialog = modal;
    modal.addEventListener('close', () => {
      modal.remove();
      if (dialog !== modal) return;
      dialog = null;
      form = null;
      document.getElementById('share-library-button')?.focus();
    });
    document.body.appendChild(dialog);
    form = { busy: false };
    editShare();
    loadDialog(form);
    dialog.showModal();
  }

  function leave() {
    clearTimeout(view?.timer);
    view = null;
  }

  function reset() {
    ++listingRequest;
    sent = [];
    received = [];
    leave();
    if (dialog?.open) dialog.close();
  }

  async function loadPapers(current) {
    const request = ++current.listRequest;
    const params = new URLSearchParams({ q: current.q, project: current.project, offset: current.offset, limit: pageSize });
    current.loading = true;
    current.error = '';
    render();
    try {
      const data = await api(`${apiPath(current.ownerId)}?${params}`);
      if (view !== current || request !== current.listRequest) return;
      if (current.project && !data.projects.some(project => project.id === current.project)) {
        current.project = '';
        current.offset = 0;
        loadPapers(current);
        return;
      }
      current.data = data;
      current.unavailable = '';
    } catch (error) {
      if (view !== current || request !== current.listRequest) return;
      current.data = null;
      current.error = error.message;
      if (error.status === 404) {
        ++current.paperRequest;
        current.paper = null;
        current.unavailable = error.message;
        received = received.filter(owner => owner.id !== current.ownerId);
      }
    } finally {
      if (view === current && request === current.listRequest) {
        current.loading = false;
        render();
      }
    }
  }

  async function loadPaper(current, paperId) {
    const request = ++current.paperRequest;
    try {
      const data = await api(`${apiPath(current.ownerId)}/paper?${new URLSearchParams({ id: paperId })}`);
      if (view !== current || request !== current.paperRequest) return;
      current.paper = data;
    } catch (error) {
      if (view !== current || request !== current.paperRequest) return;
      current.paperError = error.message;
      if (error.status === 404) loadPapers(current);
    }
    render();
  }

  function activate(ownerId, paperId) {
    const changedOwner = !view || view.ownerId !== ownerId;
    if (changedOwner) {
      leave();
      view = { ownerId, q: '', project: '', offset: 0, listRequest: 0, paperRequest: 0, data: null, error: '' };
    }
    view.paperId = paperId;
    view.paper = null;
    view.paperError = '';
    ++view.paperRequest;
    if (ownerId && (changedOwner || !paperId)) loadPapers(view);
    if (ownerId && paperId) loadPaper(view, paperId);
  }

  function renderDetail(current) {
    const paper = current.paper;
    if (!paper) return h('aside', { class: 'detail-pane shared-detail' },
      h('div', { class: 'empty', role: current.paperError ? 'alert' : 'status' },
        current.paperError || (current.paperId ? 'Loading paper…' : 'Select a paper to inspect it.')));
    const links = new Map();
    if (paper.canonical_url) links.set(paper.canonical_url, 'Paper');
    if (paper.doi) links.set('https://doi.org/' + paper.doi.split('/').map(encodeURIComponent).join('/'), 'DOI');
    if (paper.arxiv_id) links.set('https://arxiv.org/abs/' + paper.arxiv_id.split('/').map(encodeURIComponent).join('/'), 'arXiv');
    if (paper.openreview_id) links.set('https://openreview.net/forum?id=' + encodeURIComponent(paper.openreview_id), 'OpenReview');
    paper.artifacts.forEach(artifact => { if (!links.has(artifact.url)) links.set(artifact.url, artifact.kind); });
    return h('aside', { class: 'detail-pane shared-detail', 'data-scroll-key': 'shared-detail' },
      h('header', { class: 'detail-header' },
        h('div', { class: 'detail-id shared-project-labels' }, paper.projects.map(project =>
          h('span', { class: 'project-name' }, topicIcon(project), project.label))),
        h('h2', { class: 'detail-title' }, paper.title),
        h('div', { class: 'detail-meta' }, [authorsToText(paper.authors), paper.venue, paper.year].filter(Boolean).join(' · '))),
      paper.abstract ? h('section', { class: 'detail-section' }, h('h3', { class: 'panel-title' }, 'Abstract'),
        h('p', { class: 'detail-abstract' }, paper.abstract)) : null,
      links.size ? h('section', { class: 'detail-section' }, h('h3', { class: 'panel-title' }, 'Source links'),
        h('div', { class: 'artifact-list' }, [...links].map(([href, label]) =>
          h('a', { class: 'artifact-link', href, target: '_blank', rel: 'noopener noreferrer' }, label, ' ↗')))) : null);
  }

  function renderView() {
    const current = view;
    if (!current?.ownerId) return h('main', { class: 'empty' }, 'This shared library is unavailable.');
    const data = current.data;
    const owner = data?.owner || received.find(account => account.id === current.ownerId);
    const pageLink = (offset, label, name, disabled) => h('button', { class: 'icon-button', type: 'button',
      disabled, ariaLabel: name, 'data-focus-key': name, onclick: () => {
        current.offset = offset; loadPapers(current);
      } }, label);
    const resetQuery = () => {
      clearTimeout(current.timer);
      current.offset = 0;
      loadPapers(current);
    };
    return h('div', { class: 'screen' },
      h('header', { class: 'shared-library-heading' }, peopleIcon(),
        h('h1', null, owner ? libraryName(owner) : 'Shared library'), h('span', { class: 'soft' }, 'Read only')),
      navigation(true),
      current.unavailable ? h('main', { class: 'empty', role: 'alert' }, current.unavailable) :
      h('div', { class: `library-layout shared-layout${current.paperId ? ' shared-paper-open' : ''}` },
        h('aside', { class: 'facet-rail' }, navigation()),
        h('main', { class: 'table-region shared-list' },
          h('div', { class: 'query-toolbar' },
            h('div', { class: 'query-wrap' },
              h('input', { class: 'query-input', id: 'shared-search', type: 'search', ariaLabel: 'Search shared library',
                placeholder: 'Search papers', value: current.q, maxlength: 300, oninput: event => {
                  current.q = event.target.value;
                  clearTimeout(current.timer);
                  current.timer = setTimeout(resetQuery, 200);
                } })),
            data?.projects.length ? h('select', { class: 'select shared-project-select', id: 'shared-project',
              ariaLabel: 'Shared project', onchange: event => { current.project = event.target.value; resetQuery(); } },
            h('option', { value: '', selected: !current.project }, 'All shared projects'),
            ...data.projects.map(project => h('option', { value: project.id, selected: project.id === current.project }, project.label))) : null),
          h('div', { class: 'table-scroll', 'data-scroll-key': 'shared-papers' },
            current.error ? h('div', { class: 'empty', role: 'alert' }, current.error)
              : data?.papers.length ? data.papers.map(paper => h('a', {
                class: 'paper-row shared-paper-row', href: viewUrl(current.ownerId, paper.id),
                'data-focus-key': `shared-paper-${paper.id}`,
                ariaCurrent: current.paperId === paper.id ? 'page' : null,
                onclick: event => { event.preventDefault(); openView(current.ownerId, paper.id); }
              }, h('div', null, h('span', { class: 'title-text' }, paper.title),
                h('span', { class: 'authors' }, authorsToText(paper.authors))),
              h('div', { class: 'shared-paper-venue' }, [paper.venue, paper.year].filter(Boolean).join(' · '))))
              : h('div', { class: 'empty', role: 'status' }, current.loading ? 'Loading papers…' : 'No shared papers match.')),
          data ? h('div', { class: 'table-footer shared-footer' }, h('div', { class: 'pagination' },
            pageLink(Math.max(0, current.offset - pageSize), '‹', 'Previous shared page', current.loading || !current.offset),
            h('span', { role: 'status' }, `${data.total ? current.offset + 1 : 0}–${Math.min(current.offset + pageSize, data.total)} / ${data.total}`),
            pageLink(current.offset + pageSize, '›', 'Next shared page', current.loading || current.offset + pageSize >= data.total))) : null),
        h('button', { class: 'btn shared-return', type: 'button', onclick: () => openView(current.ownerId) }, 'Back to shared papers'),
        renderDetail(current))
    );
  }

  return { refresh, reset, navigation, manage, renderView, activate, leave,
    hasReceived: () => received.length > 0, isManaging: () => Boolean(dialog?.open) };
};
