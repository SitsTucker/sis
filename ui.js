/** ui.js — sidebar, dark mode, charts, popups, profile, pagination, ID cards, activity log. */

const byId = id => document.getElementById(id);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ----- sidebar navigation ----- */
const VIEWS = { dashboard: 'Dashboard', students: 'Students', activity: 'Activity log', settings: 'Settings' };
function showView() {
    const name = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'dashboard';
    document.querySelectorAll('.view').forEach(v => v.hidden = v.dataset.view !== name);
    document.querySelectorAll('nav a').forEach(a => a.classList.toggle('active', a.dataset.view === name));
    byId('page-title').textContent = VIEWS[name];
}
addEventListener('hashchange', showView);
showView();

/* ----- dark mode ----- */
function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('sis-theme', theme); } catch (e) {}
    document.querySelectorAll('.theme-btn').forEach(b =>
        b.textContent = theme === 'dark' ? '☀️ Light mode' : '🌙 Dark mode');
}
document.querySelectorAll('.theme-btn').forEach(b => b.addEventListener('click', () =>
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')));
setTheme(document.documentElement.dataset.theme || 'light');

/* ----- avatars and GPA badges ----- */
function initials(name) {
    const w = String(name).trim().split(/\s+/);
    return ((Array.from(w[0] || '')[0] || '') + (w.length > 1 ? Array.from(w[w.length - 1])[0] : '')).toUpperCase();
}
function avatar(s) {
    let h = 0;
    for (const c of String(s.name)) h = (h * 31 + c.codePointAt(0)) % 360;
    return `<i class="avatar" style="background:hsl(${h} 55% 40%)">${escapeHtml(initials(s.name))}</i>`;
}
function gpaBadge(gpa) {
    if (gpa === null || gpa === undefined) return '—';
    const level = gpa >= 3.5 ? 'high' : gpa >= 2.5 ? 'mid' : 'low';
    return `<span class="gpa gpa-${level}">${Number(gpa).toFixed(2)}</span>`;
}

/* ----- animated numbers ----- */
const counters = new WeakMap();
function countUp(el, to, decimals = 0) {
    cancelAnimationFrame(counters.get(el));
    if (to === null) { el.textContent = '—'; return; }
    if (reduceMotion) { el.textContent = to.toFixed(decimals); return; }
    const start = performance.now();
    const step = now => {
        const t = Math.min(Math.max((now - start) / 900, 0), 1);
        el.textContent = (to * (1 - Math.pow(1 - t, 3))).toFixed(decimals);
        if (t < 1) counters.set(el, requestAnimationFrame(step));
    };
    counters.set(el, requestAnimationFrame(step));
}

/* ----- dashboard: numbers, charts, leaderboard ----- */
const COLORS = ['#4f6df5', '#12a594', '#f0a020', '#e5484d', '#8e4ec6', '#7c8594'];
function renderStats() {
    const gpas = allStudents.filter(s => s.gpa !== null).map(s => s.gpa);
    const counts = {};
    allStudents.forEach(s => {
        const p = programOf(s) || 'No program';
        counts[p] = (counts[p] || 0) + 1;
    });
    const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]);

    const key = JSON.stringify(allStudents);
    if (renderStats.last === key) return; // don't replay animations while searching
    renderStats.last = key;

    countUp(byId('stat-total'), allStudents.length);
    countUp(byId('stat-gpa'), gpas.length ? gpas.reduce((a, b) => a + b, 0) / gpas.length : null, 2);
    countUp(byId('stat-programs'), rows.length);

    const empty = '<p class="muted">No students yet.</p>';
    let offset = 0;
    byId('chart-programs').innerHTML = rows.length ? `<div class="donut-wrap">
        <svg class="donut" viewBox="0 0 42 42">${rows.map(([p, n], i) => {
            const pct = n / allStudents.length * 100;
            const seg = `<circle cx="21" cy="21" r="15.915" fill="none" stroke="${COLORS[i % COLORS.length]}"
                stroke-width="6" stroke-dasharray="${pct} ${100 - pct}" stroke-dashoffset="${25 - offset}"/>`;
            offset += pct;
            return seg;
        }).join('')}</svg>
        <ul class="legend">${rows.map(([p, n], i) => `<li><i style="background:${COLORS[i % COLORS.length]}"></i>
            <span>${escapeHtml(p)}</span><b>${n}</b></li>`).join('')}</ul></div>` : empty;

    const years = [1, 2, 3, 4].map(y => allStudents.filter(s => s.year === y).length);
    const max = Math.max(...years, 1);
    byId('chart-years').innerHTML = allStudents.length ? `<div class="bars">${years.map((n, i) => `
        <div><b>${n}</b><i style="height:${n / max * 130}px"></i><span>${['1st', '2nd', '3rd', '4th'][i]}</span></div>`).join('')}</div>` : empty;

    const top = allStudents.filter(s => s.gpa !== null).sort((a, b) => b.gpa - a.gpa).slice(0, 5);
    byId('leaders').innerHTML = top.length ? top.map((s, i) => `<li>
        <em>${['🥇', '🥈', '🥉'][i] || i + 1}</em>${avatar(s)}
        <div><b>${escapeHtml(s.name)}</b><small>${escapeHtml(s.major)}</small></div>${gpaBadge(s.gpa)}</li>`).join('') : empty;
}

/* ----- pagination ----- */
const PAGE_SIZE = 10;
let page = 1, printingList = false;
function pageSlice(list) {
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    page = Math.min(Math.max(page, 1), pages);
    byId('pager').innerHTML = list.length > PAGE_SIZE ? `
        <button type="button" class="btn btn-secondary btn-sm" data-step="-1" ${page === 1 ? 'disabled' : ''}>← Back</button>
        <span>Page ${page} of ${pages}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-step="1" ${page === pages ? 'disabled' : ''}>Next →</button>` : '';
    return printingList ? list : list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
}
byId('pager').addEventListener('click', e => {
    const b = e.target.closest('[data-step]');
    if (!b) return;
    page += Number(b.dataset.step);
    renderTable(shownStudents);
});
// Printing the list prints every matching student, not just this page
addEventListener('beforeprint', () => { printingList = true; renderTable(shownStudents); });
addEventListener('afterprint', () => {
    printingList = false;
    document.body.classList.remove('print-card');
    renderTable(shownStudents);
});

/* ----- "Are you sure?" popup ----- */
function askConfirm(title, text, yesLabel) {
    const d = byId('confirm-dialog');
    byId('confirm-title').textContent = title;
    byId('confirm-text').textContent = text;
    byId('confirm-yes').textContent = yesLabel;
    d.returnValue = '';
    d.showModal();
    byId('confirm-no').focus();
    return new Promise(resolve =>
        d.addEventListener('close', () => resolve(d.returnValue === 'yes'), { once: true }));
}
byId('confirm-yes').addEventListener('click', () => byId('confirm-dialog').close('yes'));
byId('confirm-no').addEventListener('click', () => byId('confirm-dialog').close());

/* ----- student profile + ID card ----- */
let profileStudent = null;
function openProfile(s) {
    profileStudent = s;
    const rows = [['Student ID', s.student_no], ['Age', s.age], ['Email', s.email],
                  ['Program', s.major], ['Year level', s.year]];
    byId('profile-body').innerHTML = `<div class="profile-head">${avatar(s)}<h2>${escapeHtml(s.name)}</h2>${gpaBadge(s.gpa)}</div>
        <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v) || '—'}</dd>`).join('')}</dl>`;
    byId('profile').showModal();
}
byId('profile-close').addEventListener('click', () => byId('profile').close());
byId('profile').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

byId('idcard-btn').addEventListener('click', () => {
    const s = profileStudent;
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
    const qr = qrcode(0, 'M');
    qr.addData(`Student ID: ${s.student_no}\nName: ${s.name}\nProgram: ${s.major || '-'}\nYear: ${s.year}`);
    qr.make();
    byId('idcard-body').innerHTML = `<div class="id-card">
        <header>🎓 Student Information System</header>
        <div class="id-main">
            <div>${avatar(s)}<h3>${escapeHtml(s.name)}</h3>
                <p>${escapeHtml(s.major) || '—'}</p><p>Year ${s.year}</p>
                <strong>${escapeHtml(s.student_no)}</strong></div>
            ${qr.createSvgTag({ cellSize: 3, margin: 8, scalable: true })}
        </div></div>`;
    byId('profile').close();
    byId('idcard').showModal();
});
byId('idcard-close').addEventListener('click', () => byId('idcard').close());
byId('idcard-print').addEventListener('click', () => {
    document.body.classList.add('print-card');
    window.print();
});

/* ----- activity log ----- */
async function loadActivity() {
    const list = byId('activity-list');
    try {
        const items = await API.activity();
        const icons = { added: '➕', edited: '✏️', deleted: '🗑️', cleared: '🧹', password: '🔒' };
        list.innerHTML = items.length ? items.map(a => `<li><i>${icons[a.action] || '•'}</i>
            <div><b>${escapeHtml(a.admin)}</b> ${a.action === 'password' ? 'changed their password'
                : escapeHtml(a.action) + ' ' + escapeHtml(a.details)}
            <small>${escapeHtml(new Date(a.created_at.replace(' ', 'T') + 'Z').toLocaleString())}</small></div></li>`).join('')
            : '<li class="muted">Nothing yet. Add or edit a student and it will show up here.</li>';
    } catch (err) {
        list.innerHTML = `<li class="muted">${escapeHtml(err.message)}</li>`;
    }
}
