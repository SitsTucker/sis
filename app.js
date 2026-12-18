/**
 * app.js — UI controller.
 */

const els = {
    form: document.getElementById('student-form'),
    formTitle: document.getElementById('form-title'),
    submitBtn: document.getElementById('submit-btn'),
    cancelBtn: document.getElementById('cancel-btn'),
    id: document.getElementById('student-id'),
    name: document.getElementById('name'),
    age: document.getElementById('age'),
    email: document.getElementById('email'),
    program: document.getElementById('program'),
    subGroup: document.getElementById('sub-program-group'),
    subProgram: document.getElementById('sub-program'),
    year: document.getElementById('year'),
    gpa: document.getElementById('gpa'),
    list: document.getElementById('student-list'),
    count: document.getElementById('count'),
    search: document.getElementById('search'),
    clearBtn: document.getElementById('clear-btn'),
    exportBtn: document.getElementById('export-btn'),
    userName: document.getElementById('user-name'),
    logoutBtn: document.getElementById('logout-btn'),
    recoveryBtn: document.getElementById('recovery-btn'),
    rcDialog: document.getElementById('rc-dialog'),
    rcForm: document.getElementById('rc-form'),
    rcError: document.getElementById('rc-error'),
    rcPassword: document.getElementById('rc-password'),
    rcGenerate: document.getElementById('rc-generate'),
    rcCancel: document.getElementById('rc-cancel'),
    rcResult: document.getElementById('rc-result'),
    rcCode: document.getElementById('rc-code'),
    rcCopy: document.getElementById('rc-copy'),
    rcDone: document.getElementById('rc-done'),
    toast: document.getElementById('toast'),
};

let allStudents = [];
let shownStudents = [];
let editingId = null;
let sortKey = null;
let sortDir = 1;
const $id = id => document.getElementById(id);

// Read the Major options from index.html once. Each <option> carries a
// data-program attribute saying which Program it belongs to.
const ALL_MAJORS = Array.from(els.subProgram.options)
    .filter(o => o.value)
    .map(o => ({
        value: o.value,
        label: o.textContent.trim(),
        program: o.dataset.program,
    }));

/* ---------- Utilities ---------- */

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

let toastTimer;
function showToast(message, type = '') {
    els.toast.textContent = message;
    els.toast.className = 'toast show ' + type;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        els.toast.className = 'toast ' + type;
    }, 2500);
}

/* ---------- Program / Major dropdowns ---------- */

// Show only the majors that belong to `program`; hide the Major field if none.
function updateMajorOptions(program, selected = '') {
    const options = ALL_MAJORS.filter(m => m.program === program);

    els.subProgram.innerHTML =
        '<option value="">— Select major —</option>' +
        options
            .map(m => `<option value="${escapeHtml(m.value)}">${escapeHtml(m.label)}</option>`)
            .join('');

    els.subGroup.hidden = options.length === 0;
    els.subProgram.value = options.some(m => m.value === selected) ? selected : '';
}

/* ---------- Rendering ---------- */

function renderTable(all) {
    els.count.textContent = allStudents.length;
    const students = pageSlice(all);

    if (students.length === 0) {
        const msg =
            allStudents.length === 0
                ? 'No students yet. Add one above.'
                : 'No matching students.';
        els.list.innerHTML = `<tr><td colspan="9" class="empty">${msg}</td></tr>`;
        return;
    }

    els.list.innerHTML = students
        .map(
            s => `
        <tr>
            <td>${escapeHtml(s.student_no)}</td>
            <td><button type="button" class="person" data-action="view" data-id="${s.id}">${avatar(s)}<span>${escapeHtml(s.name)}</span></button></td>
            <td>${s.age ?? '—'}</td>
            <td>${escapeHtml(s.email) || '—'}</td>
            <td>${escapeHtml(s.major) || '—'}</td>
            <td>${s.year}</td>
            <td>${gpaBadge(s.gpa)}</td>
            <td>
                <div class="actions">
                    <button class="btn btn-secondary btn-sm" data-action="edit" data-id="${s.id}">Edit</button>
                    <button class="btn btn-danger btn-sm" data-action="delete" data-id="${s.id}">Delete</button>
                </div>
            </td>
        </tr>`
        )
        .join('');
}

function applySearch() {
    const q = els.search.value.trim().toLowerCase();
    const filtered = allStudents
        .filter(s => !q || [s.student_no, s.name, s.email, s.major].some(v =>
            String(v ?? '').toLowerCase().includes(q)))
        .filter(s => !$id('filter-program').value || programOf(s) === $id('filter-program').value)
        .filter(s => !$id('filter-year').value || String(s.year) === $id('filter-year').value);

    if (sortKey) {
        filtered.sort((a, b) => {
            const x = a[sortKey] ?? '', y = b[sortKey] ?? '';
            if (x === '' || y === '') return (x === '') - (y === ''); // blanks last
            return sortDir * String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
        });
    }
    document.querySelectorAll('.sort').forEach(b => {
        b.dataset.dir = b.dataset.sort === sortKey ? (sortDir > 0 ? 'asc' : 'desc') : '';
    });

    shownStudents = filtered;
    renderStats();
    renderTable(filtered);
}

function programOf(s) {
    return String(s.major ?? '').split(' - ')[0];
}

async function refresh() {
    try {
        allStudents = await API.list();
        fillProgramFilter();
        applySearch();
        loadActivity();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

/* ---------- Form handling ---------- */

function readForm() {
    // Combine program + major into the single `major` column the DB has
    const program = els.program.value;
    const sub = els.subProgram.value;
    const major = sub ? `${program} - ${sub}` : program;

    return {
        student_no: $id('student-no').value.trim(),
        name: els.name.value.trim(),
        age: els.age.value,
        email: els.email.value.trim(),
        major: major,
        year: els.year.value,
        gpa: els.gpa.value,
    };
}

function resetForm() {
    els.form.reset();
    els.id.value = '';
    editingId = null;
    updateMajorOptions(''); // hides the Major field again
    els.formTitle.textContent = 'Add New Student';
    els.submitBtn.textContent = 'Add Student';
    els.cancelBtn.hidden = true;
}

function enterEditMode(student) {
    editingId = student.id;
    els.id.value = student.id;
    $id('student-no').value = student.student_no ?? '';
    els.name.value = student.name ?? '';
    els.age.value = student.age ?? '';
    els.email.value = student.email ?? '';

    // Saved as "Program - Major". Split on the FIRST " - " only, because
    // some majors (e.g. "BSED - English Major") contain " - " themselves.
    const saved = String(student.major ?? '');
    const cut = saved.indexOf(' - ');
    const program = cut === -1 ? saved : saved.slice(0, cut);
    const sub = cut === -1 ? '' : saved.slice(cut + 3);

    els.program.value = program; // becomes '' if it isn't one of the options
    updateMajorOptions(els.program.value, sub);

    els.year.value = student.year;
    els.gpa.value = student.gpa ?? '';

    els.formTitle.textContent = `Edit Student ${student.student_no}`;
    els.submitBtn.textContent = 'Save Changes';
    els.cancelBtn.hidden = false;

    window.scrollTo({ top: 0, behavior: 'smooth' });
    els.name.focus();
}

/* ---------- Event listeners ---------- */

els.form.addEventListener('submit', async e => {
    e.preventDefault();
    els.submitBtn.disabled = true;

    try {
        const data = readForm();
        if (!data.name) throw new Error('Name is required');

        if (editingId !== null) {
            await API.update(editingId, data);
            showToast('Student updated', 'success');
        } else {
            await API.create(data);
            showToast('Student added', 'success');
        }
        resetForm();
        await refresh();
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        els.submitBtn.disabled = false;
    }
});

els.cancelBtn.addEventListener('click', resetForm);

els.search.addEventListener('input', () => { page = 1; applySearch(); });

els.program.addEventListener('change', () => {
    updateMajorOptions(els.program.value);
});

// Event delegation for Edit/Delete buttons
els.list.addEventListener('click', async e => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = Number(btn.dataset.id);

    if (btn.dataset.action === 'view') {
        const student = allStudents.find(s => s.id === id);
        if (student) openProfile(student);
    }

    if (btn.dataset.action === 'edit') {
        const student = allStudents.find(s => s.id === id);
        if (student) enterEditMode(student);
    }

    if (btn.dataset.action === 'delete') {
        const victim = allStudents.find(s => s.id === id);
        if (!await askConfirm('Delete student?', `${victim ? victim.name : 'This student'} will be deleted. This cannot be undone.`, 'Delete')) return;
        try {
            await API.remove(id);
            if (editingId === id) resetForm();
            showToast('Student deleted', 'success');
            await refresh();
        } catch (err) {
            showToast(err.message, 'error');
        }
    }
});

els.clearBtn.addEventListener('click', async () => {
    if (!await askConfirm('Erase all students?', 'Every student record will be deleted from the database. This cannot be undone.', 'Erase all')) return;
    try {
        await API.clearAll();
        resetForm();
        showToast('All data cleared', 'success');
        await refresh();
    } catch (err) {
        showToast(err.message, 'error');
    }
});

els.exportBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(allStudents, null, 2)], {
        type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `students-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
});

/* ---------- Filters, sorting, print, CSV ---------- */

// Programs in the filter = programs in the form + any others already saved
function fillProgramFilter() {
    const sel = $id('filter-program'), current = sel.value;
    const names = [...new Set([
        ...Array.from(els.program.options).map(o => o.value),
        ...allStudents.map(programOf),
    ])].filter(Boolean);
    sel.innerHTML = '<option value="">All programs</option>' +
        names.map(n => `<option>${escapeHtml(n)}</option>`).join('');
    sel.value = names.includes(current) ? current : '';
}

$id('filter-program').addEventListener('change', () => { page = 1; applySearch(); });
$id('filter-year').addEventListener('change', () => { page = 1; applySearch(); });

document.querySelectorAll('.sort').forEach(btn => btn.addEventListener('click', () => {
    const key = btn.dataset.sort;
    // GPA starts highest first; everything else starts A-Z / lowest first
    sortDir = key === sortKey ? -sortDir : (key === 'gpa' ? -1 : 1);
    sortKey = key;
    page = 1;
    applySearch();
}));

$id('print-btn').addEventListener('click', () => window.print());

$id('csv-btn').addEventListener('click', () => {
    if (!shownStudents.length) return showToast('No students to export', 'error');
    const cell = v => {
        let t = String(v ?? '');
        if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // stop Excel running it as a formula
        return '"' + t.replace(/"/g, '""') + '"';
    };
    const rows = [['Student ID', 'Name', 'Age', 'Email', 'Program', 'Year', 'GPA'],
        ...shownStudents.map(s => [s.student_no, s.name, s.age, s.email, s.major, s.year, s.gpa])];
    const blob = new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n')],
        { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `students-${new Date().toLocaleDateString('en-CA')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

/* ---------- Change password dialog ---------- */

$id('pw-btn').addEventListener('click', () => {
    $id('pw-form').reset();
    $id('pw-error').hidden = true;
    $id('pw-dialog').showModal();
    $id('pw-current').focus();
});
$id('pw-cancel').addEventListener('click', () => $id('pw-dialog').close());
$id('pw-dialog').addEventListener('close', () => $id('pw-form').reset());

$id('pw-form').addEventListener('submit', async e => {
    e.preventDefault();
    const error = $id('pw-error');
    error.hidden = true;
    $id('pw-save').disabled = true;
    try {
        if ($id('pw-new').value !== $id('pw-confirm').value) throw new Error('New passwords do not match.');
        await API.changePassword($id('pw-current').value, $id('pw-new').value);
        $id('pw-dialog').close();
        showToast('Password changed', 'success');
        loadActivity();
    } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
    } finally {
        $id('pw-save').disabled = false;
    }
});

/* ---------- Recovery code dialog ---------- */

function openRecoveryDialog() {
    els.rcForm.hidden = false;
    els.rcResult.hidden = true;
    els.rcError.hidden = true;
    els.rcPassword.value = '';
    els.rcCode.textContent = '';
    els.rcDialog.showModal();
    els.rcPassword.focus();
}

els.recoveryBtn.addEventListener('click', openRecoveryDialog);
els.rcCancel.addEventListener('click', () => els.rcDialog.close());
els.rcDone.addEventListener('click', () => els.rcDialog.close());

// Once the new code is on screen, Esc must not throw it away by accident
els.rcDialog.addEventListener('cancel', e => {
    if (!els.rcResult.hidden) e.preventDefault();
});

// Never leave the code or the typed password sitting in the page
els.rcDialog.addEventListener('close', () => {
    els.rcCode.textContent = '';
    els.rcPassword.value = '';
});

els.rcForm.addEventListener('submit', async e => {
    e.preventDefault();
    els.rcError.hidden = true;
    els.rcGenerate.disabled = true;
    try {
        const r = await API.newRecoveryCode(els.rcPassword.value);
        els.rcPassword.value = '';
        els.rcCode.textContent = r.recoveryCode;
        els.rcForm.hidden = true;
        els.rcResult.hidden = false;
        els.rcCopy.textContent = 'Copy code';
    } catch (err) {
        els.rcError.textContent = err.message;
        els.rcError.hidden = false;
        els.rcPassword.select();
    } finally {
        els.rcGenerate.disabled = false;
    }
});

els.rcCopy.addEventListener('click', async () => {
    const ok = await copyElementText(els.rcCode);
    els.rcCopy.textContent = ok ? 'Copied ✓' : 'Press Ctrl+C to copy';
    setTimeout(() => { els.rcCopy.textContent = 'Copy code'; }, 2500);
});

els.logoutBtn.addEventListener('click', async () => {
    try {
        await API.logout();
    } catch (err) {
        showToast(err.message, 'error');
        return;
    }
    window.location.replace('login.html');
});

/* ---------- Start ---------- */

// Only admins get past this point: ask the server who is logged in, send
// everyone else to the login page, then load the students.
async function init() {
    updateMajorOptions('');
    try {
        const session = await API.session();
        if (!session.loggedIn) {
            window.location.replace('login.html');
            return;
        }
        els.userName.textContent = session.username;
        document.body.classList.remove('auth-pending');
        await refresh();
    } catch (err) {
        // Couldn't reach the server: show the page so the error is visible
        document.body.classList.remove('auth-pending');
        showToast(err.message, 'error');
    }
}

init();