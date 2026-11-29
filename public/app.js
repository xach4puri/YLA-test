const state = {
  user: null,
  profile: null,
  status: null,
  participants: [],
  currentView: 'home',
  countdownTimer: null,
};

const ROLE_LABELS = {
  admin: 'ადმინისტრატორი',
  organizer: 'ორგანიზატორი',
  participant: 'მონაწილე',
};

const STATUS_LABELS = {
  pending: 'მოლოდინში',
  confirmed: 'დადასტურებული',
  rejected: 'უარყოფილი',
};

const CLOSED_REASON_MESSAGES = {
  manually_closed: 'რეგისტრაცია დროებით შეჩერებულია ორგანიზატორების მიერ.',
  deadline_passed: 'რეგისტრაციის ვადა ამოიწურა — რეგისტრაცია ავტომატურად დაიხურა.',
  limit_reached: 'მონაწილეთა მაქსიმალური რაოდენობა შეივსო — რეგისტრაცია ავტომატურად დაიხურა.',
};

function $(id) {
  return document.getElementById(id);
}

function isOrganizer(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'organizer'));
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'მოთხოვნის შესრულება ვერ მოხერხდა');
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function showToast(message) {
  const el = $('globalToast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    el.classList.add('hidden');
  }, 3600);
}

function showBoxError(elementId, message) {
  const el = $(elementId);
  if (!message) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = message;
  el.classList.remove('hidden');
}

function formatDateKa(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('ka-GE', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function toDatetimeLocalValue(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatRemainingTime(deadlineIso) {
  const target = new Date(deadlineIso).getTime();
  const diff = target - Date.now();
  if (Number.isNaN(target) || diff <= 0) {
    return null;
  }
  const totalMinutes = Math.floor(diff / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  return `${days} დღე ${hours} სთ ${minutes} წთ`;
}

function renderHeaderAndNav() {
  const user = state.user;
  const org = isOrganizer(user);

  $('headerGuestActions').classList.toggle('hidden', Boolean(user));
  $('headerUserActions').classList.toggle('hidden', !user);
  $('navProfileBtn').classList.toggle('hidden', !user || !state.profile);
  $('navAdminBtn').classList.toggle('hidden', !org);

  if (user) {
    $('headerUserBadge').textContent = `${user.fullName} (${ROLE_LABELS[user.role] || user.role})`;
  }

  document.querySelectorAll('.nav-link').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nav === state.currentView);
  });
}

function renderRegistrationAvailability() {
  const st = state.status;
  if (!st) return;

  // Check client-side clock against deadline as well so UI auto-closes right on time
  const deadlinePassedNow = st.deadline ? Date.now() >= new Date(st.deadline).getTime() : false;
  const effectiveOpen = st.isOpen && !deadlinePassedNow;
  const effectiveReason = !st.isOpen ? st.reason : deadlinePassedNow ? 'deadline_passed' : 'open';

  $('headerTitle').textContent = st.olympiadTitle || 'ოლიმპიადა 2026';
  $('homeOlympiadTitle').textContent = st.olympiadTitle || 'ეროვნული სასწავლო ოლიმპიადა 2026';
  $('infoEventDate').textContent = st.eventDateText || '—';
  $('infoFormat').textContent = st.formatText || '—';
  $('infoDeadline').textContent = formatDateKa(st.deadline);

  const badge = $('homeStatusBadge');
  badge.className = `badge ${effectiveOpen ? 'badge-open' : 'badge-closed'}`;
  badge.textContent = effectiveOpen ? 'რეგისტრაცია ღიაა' : 'რეგისტრაცია დახურულია';

  if (effectiveOpen) {
    const remaining = formatRemainingTime(st.deadline);
    const spotsText = st.remainingSpots !== null ? ` • ${st.remainingSpots} ადგილი` : '';
    $('infoCountdown').textContent = `${remaining || 'მალე სრულდება'}${spotsText}`;
  } else {
    $('infoCountdown').textContent = 'ვადა ამოიწურა / დახურულია';
  }

  $('homeRegisteredCounter').textContent = `დარეგისტრირებული მონაწილეები: ${st.registeredCount}`;

  // Buttons in header & hero
  const headerReg = $('headerRegisterBtn');
  const heroReg = $('heroRegisterBtn');
  if (effectiveOpen) {
    headerReg.disabled = false;
    headerReg.textContent = 'რეგისტრაცია';
    heroReg.disabled = false;
    heroReg.textContent = 'რეგისტრაციის გავლა';
  } else {
    headerReg.disabled = true;
    headerReg.textContent = 'რეგისტრაცია დასრულებულია';
    heroReg.disabled = true;
    heroReg.textContent = 'რეგისტრაცია დასრულებულია';
  }

  // If user is already logged in, hide redundant hero login button
  $('heroLoginBtn').classList.toggle('hidden', Boolean(state.user));
  if (state.user) {
    heroReg.classList.add('hidden');
  } else {
    heroReg.classList.remove('hidden');
  }

  // Register view form lock when closed
  const closedBanner = $('registerClosedBanner');
  const regForm = $('registerForm');
  const regSubmit = $('registerSubmitBtn');
  if (!effectiveOpen) {
    closedBanner.textContent = CLOSED_REASON_MESSAGES[effectiveReason] || 'რეგისტრაცია დახურულია.';
    closedBanner.classList.remove('hidden');
    Array.from(regForm.elements).forEach((el) => {
      if (el.dataset.nav !== 'login') el.disabled = true;
    });
    regSubmit.disabled = true;
  } else {
    closedBanner.classList.add('hidden');
    Array.from(regForm.elements).forEach((el) => {
      el.disabled = false;
    });
    regSubmit.disabled = false;
  }
}

function renderProfileView() {
  const profile = state.profile;
  if (!profile) return;

  $('profileFullNameHeading').textContent = profile.fullName;
  $('profileEmailText').textContent = profile.email;
  $('profileCode').textContent = profile.code;

  const badge = $('profileStatusBadge');
  badge.textContent = STATUS_LABELS[profile.status] || profile.status;
  badge.className = `status-badge status-${profile.status}`;

  $('profFullName').value = profile.fullName;
  $('profPhone').value = profile.phone;
  $('profCity').value = profile.city;
  $('profSchool').value = profile.school;
  $('profGrade').value = profile.grade;
  $('profCreatedAt').value = formatDateKa(profile.createdAt);

  const canEdit = Boolean(state.status && state.status.isOpen) || isOrganizer(state.user);
  $('profileEditLockedNotice').classList.toggle('hidden', canEdit);
  ['profFullName', 'profPhone', 'profCity', 'profSchool', 'profGrade'].forEach((id) => {
    $(id).disabled = !canEdit;
  });
  $('profileSaveBtn').disabled = !canEdit;
}

function renderParticipantsTable() {
  const tbody = $('participantsTableBody');
  tbody.innerHTML = '';

  if (state.participants.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 8;
    td.className = 'empty-cell';
    td.textContent = 'მონაწილეები ვერ მოიძებნა';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const p of state.participants) {
    const tr = document.createElement('tr');

    const tdCode = document.createElement('td');
    const codeStrong = document.createElement('strong');
    codeStrong.textContent = p.code;
    tdCode.appendChild(codeStrong);

    const tdName = document.createElement('td');
    const nameStrong = document.createElement('strong');
    nameStrong.textContent = p.fullName;
    const dateSub = document.createElement('span');
    dateSub.className = 'cell-sub';
    dateSub.textContent = formatDateKa(p.createdAt);
    tdName.append(nameStrong, dateSub);

    const tdContact = document.createElement('td');
    const emailDiv = document.createElement('div');
    emailDiv.textContent = p.email;
    const phoneSub = document.createElement('span');
    phoneSub.className = 'cell-sub';
    phoneSub.textContent = p.phone;
    tdContact.append(emailDiv, phoneSub);

    const tdSchool = document.createElement('td');
    const cityDiv = document.createElement('div');
    cityDiv.textContent = p.city;
    const schoolSub = document.createElement('span');
    schoolSub.className = 'cell-sub';
    schoolSub.textContent = p.school;
    tdSchool.append(cityDiv, schoolSub);

    const tdGrade = document.createElement('td');
    tdGrade.textContent = p.grade === 'სტუდენტი' ? 'სტუდენტი' : `${p.grade} კლასი`;

    const tdStatus = document.createElement('td');
    const select = document.createElement('select');
    select.className = 'row-status-select';
    select.setAttribute('aria-label', `${p.fullName} სტატუსი`);
    for (const [val, label] of Object.entries(STATUS_LABELS)) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      if (p.status === val) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener('change', async () => {
      try {
        await apiFetch(`/api/admin/participants/${p.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: select.value }),
        });
        showToast('მონაწილის სტატუსი განახლდა');
        await loadAdminData();
      } catch (err) {
        showToast(err.message);
        select.value = p.status;
      }
    });
    tdStatus.appendChild(select);

    const tdNote = document.createElement('td');
    tdNote.textContent = p.organizerNote || '—';

    const tdActions = document.createElement('td');
    tdActions.className = 'row-actions';
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-ghost btn-sm';
    editBtn.textContent = 'შეცვლა';
    editBtn.addEventListener('click', () => openParticipantModal(p));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger-ghost btn-sm';
    delBtn.textContent = 'წაშლა';
    delBtn.addEventListener('click', () => handleDeleteParticipant(p));

    tdActions.append(editBtn, delBtn);

    tr.append(tdCode, tdName, tdContact, tdSchool, tdGrade, tdStatus, tdNote, tdActions);
    tbody.appendChild(tr);
  }
}

async function loadPublicStatus() {
  state.status = await apiFetch('/api/public/status');
  renderRegistrationAvailability();
}

async function loadCurrentSession() {
  try {
    const me = await apiFetch('/api/me');
    state.user = me.user;
    state.profile = me.profile;
  } catch {
    state.user = null;
    state.profile = null;
  }
}

async function loadAdminData() {
  const params = new URLSearchParams();
  const q = $('adminSearchInput').value.trim();
  const status = $('adminStatusFilter').value;
  const grade = $('adminGradeFilter').value;
  if (q) params.set('q', q);
  if (status !== 'all') params.set('status', status);
  if (grade !== 'all') params.set('grade', grade);

  const [tableData, settingsData] = await Promise.all([
    apiFetch(`/api/admin/participants?${params.toString()}`),
    apiFetch('/api/admin/settings'),
  ]);

  state.participants = tableData.participants;
  state.status = tableData.registrationStatus;

  $('statTotal').textContent = tableData.summary.total;
  $('statConfirmed').textContent = tableData.summary.confirmed;
  $('statPending').textContent = tableData.summary.pending;
  $('statRegState').textContent = state.status.isOpen ? 'ღიაა' : 'დახურულია';

  $('setDeadline').value = toDatetimeLocalValue(settingsData.settings.deadline);
  $('setMaxParticipants').value = settingsData.settings.maxParticipants ?? '';
  $('setManualClosed').checked = Boolean(settingsData.settings.manualClosed);

  renderRegistrationAvailability();
  renderParticipantsTable();
}

function navigateTo(viewName, { updateHash = true } = {}) {
  let target = viewName;

  if (target === 'profile' && (!state.user || !state.profile)) {
    target = state.user && isOrganizer(state.user) ? 'admin' : 'login';
  }
  if (target === 'admin' && !isOrganizer(state.user)) {
    if (state.user) {
      showToast('წვდომა აკრძალულია: მონაწილეთა ცხრილი მხოლოდ ორგანიზატორებისთვისაა');
      target = state.profile ? 'profile' : 'home';
    } else {
      target = 'login';
    }
  }

  state.currentView = target;
  if (updateHash) {
    window.location.hash = `#${target}`;
  }

  document.querySelectorAll('.view').forEach((sec) => {
    sec.classList.toggle('hidden', sec.id !== `view-${target}`);
  });

  renderHeaderAndNav();
  renderRegistrationAvailability();

  if (target === 'profile') {
    renderProfileView();
  } else if (target === 'admin') {
    loadAdminData().catch((err) => showToast(err.message));
  }
}

function openParticipantModal(participant = null) {
  showBoxError('modalError', '');
  if (participant) {
    $('modalTitle').textContent = `მონაწილის რედაქტირება (${participant.code})`;
    $('modalParticipantId').value = participant.id;
    $('modalFullName').value = participant.fullName;
    $('modalEmail').value = participant.email;
    $('modalEmailWrap').classList.add('hidden');
    $('modalEmail').required = false;
    $('modalPhone').value = participant.phone;
    $('modalCity').value = participant.city;
    $('modalSchool').value = participant.school;
    $('modalGrade').value = participant.grade;
    $('modalStatus').value = participant.status;
    $('modalNote').value = participant.organizerNote || '';
  } else {
    $('modalTitle').textContent = 'მონაწილის ხელით დამატება';
    $('modalParticipantId').value = '';
    $('modalParticipantForm').reset();
    $('modalEmailWrap').classList.remove('hidden');
    $('modalEmail').required = true;
    $('modalStatus').value = 'confirmed';
  }
  $('participantModal').classList.remove('hidden');
}

function closeParticipantModal() {
  $('participantModal').classList.add('hidden');
}

async function handleDeleteParticipant(participant) {
  const confirmed = window.confirm(
    `ნამდვილად გსურთ მონაწილის წაშლა?\n${participant.fullName} (${participant.code})`
  );
  if (!confirmed) return;

  try {
    await apiFetch(`/api/admin/participants/${participant.id}`, { method: 'DELETE' });
    showToast('მონაწილე წაიშალა');
    await loadAdminData();
  } catch (err) {
    showToast(err.message);
  }
}

function bindEvents() {
  document.addEventListener('click', (e) => {
    const navTrigger = e.target.closest('[data-nav]');
    if (navTrigger) {
      e.preventDefault();
      if (!navTrigger.disabled) {
        navigateTo(navTrigger.dataset.nav);
      }
    }
  });

  window.addEventListener('hashchange', () => {
    const hashView = window.location.hash.replace('#', '') || 'home';
    const valid = ['home', 'register', 'login', 'profile', 'admin'];
    navigateTo(valid.includes(hashView) ? hashView : 'home', { updateHash: false });
  });

  // Demo quick-fill buttons
  document.querySelectorAll('.demo-fill').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('loginEmail').value = btn.dataset.email;
      $('loginPassword').value = btn.dataset.pass;
    });
  });

  // Register form -> auto login and redirect to profile
  $('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showBoxError('registerError', '');

    const payload = {
      fullName: $('regFullName').value,
      email: $('regEmail').value,
      password: $('regPassword').value,
      phone: $('regPhone').value,
      city: $('regCity').value,
      school: $('regSchool').value,
      grade: $('regGrade').value,
      consent: $('regConsent').checked,
    };

    try {
      const data = await apiFetch('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      state.user = data.user;
      state.profile = data.profile;
      state.status = data.registrationStatus;
      $('registerForm').reset();
      showToast('რეგისტრაცია წარმატებით დასრულდა!');
      navigateTo('profile');
    } catch (err) {
      showBoxError('registerError', err.message);
      await loadPublicStatus().catch(() => {});
    }
  });

  // Login form
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showBoxError('loginError', '');

    try {
      const data = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: $('loginEmail').value,
          password: $('loginPassword').value,
        }),
      });
      state.user = data.user;
      state.profile = data.profile;
      $('loginForm').reset();
      showToast('კეთილი იყოს თქვენი მობრძანება!');

      if (isOrganizer(state.user)) {
        navigateTo('admin');
      } else if (state.profile) {
        navigateTo('profile');
      } else {
        navigateTo('home');
      }
    } catch (err) {
      showBoxError('loginError', err.message);
    }
  });

  // Logout
  $('logoutBtn').addEventListener('click', async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.user = null;
    state.profile = null;
    state.participants = [];
    showToast('სისტემიდან გამოხვედით');
    navigateTo('home');
  });

  // Participant profile update
  $('profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showBoxError('profileError', '');

    try {
      const data = await apiFetch('/api/me/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: $('profFullName').value,
          phone: $('profPhone').value,
          city: $('profCity').value,
          school: $('profSchool').value,
          grade: $('profGrade').value,
        }),
      });
      state.user = data.user;
      state.profile = data.profile;
      renderHeaderAndNav();
      renderProfileView();
      showToast('პროფილის მონაცემები განახლდა');
    } catch (err) {
      showBoxError('profileError', err.message);
    }
  });

  // Admin filters
  let searchDebounce = null;
  $('adminSearchInput').addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      loadAdminData().catch((err) => showToast(err.message));
    }, 200);
  });
  $('adminStatusFilter').addEventListener('change', () => {
    loadAdminData().catch((err) => showToast(err.message));
  });
  $('adminGradeFilter').addEventListener('change', () => {
    loadAdminData().catch((err) => showToast(err.message));
  });

  // CSV export
  $('exportCsvBtn').addEventListener('click', () => {
    const params = new URLSearchParams();
    const q = $('adminSearchInput').value.trim();
    const status = $('adminStatusFilter').value;
    const grade = $('adminGradeFilter').value;
    if (q) params.set('q', q);
    if (status !== 'all') params.set('status', status);
    if (grade !== 'all') params.set('grade', grade);
    window.location.href = `/api/admin/participants/export?${params.toString()}`;
  });

  // Auto-close settings panel
  $('toggleSettingsBtn').addEventListener('click', () => {
    $('settingsPanel').classList.toggle('hidden');
  });
  $('closeSettingsBtn').addEventListener('click', () => {
    $('settingsPanel').classList.add('hidden');
  });
  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showBoxError('settingsError', '');

    const deadlineInput = $('setDeadline').value;
    const maxInput = $('setMaxParticipants').value.trim();

    try {
      await apiFetch('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          deadline: deadlineInput ? new Date(deadlineInput).toISOString() : undefined,
          maxParticipants: maxInput === '' ? null : Number(maxInput),
          manualClosed: $('setManualClosed').checked,
        }),
      });
      showToast('ავტო-დახურვის პარამეტრები შენახულია');
      await loadAdminData();
    } catch (err) {
      showBoxError('settingsError', err.message);
    }
  });

  // Participant add/edit modal
  $('openAddParticipantBtn').addEventListener('click', () => openParticipantModal(null));
  $('closeModalBtn').addEventListener('click', closeParticipantModal);
  $('cancelModalBtn').addEventListener('click', closeParticipantModal);

  $('modalParticipantForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showBoxError('modalError', '');
    const id = $('modalParticipantId').value;

    const payload = {
      fullName: $('modalFullName').value,
      phone: $('modalPhone').value,
      city: $('modalCity').value,
      school: $('modalSchool').value,
      grade: $('modalGrade').value,
      status: $('modalStatus').value,
      organizerNote: $('modalNote').value,
    };

    try {
      if (id) {
        await apiFetch(`/api/admin/participants/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showToast('მონაწილის მონაცემები განახლდა');
      } else {
        payload.email = $('modalEmail').value;
        await apiFetch('/api/admin/participants', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('ახალი მონაწილე დაემატა');
      }
      closeParticipantModal();
      await loadAdminData();
    } catch (err) {
      showBoxError('modalError', err.message);
    }
  });
}

async function init() {
  bindEvents();
  await Promise.all([loadPublicStatus(), loadCurrentSession()]);

  const initialHash = window.location.hash.replace('#', '');
  const valid = ['home', 'register', 'login', 'profile', 'admin'];
  let startView = valid.includes(initialHash) ? initialHash : 'home';

  if (!initialHash && state.user) {
    startView = isOrganizer(state.user) ? 'admin' : state.profile ? 'profile' : 'home';
  }

  navigateTo(startView, { updateHash: false });

  state.countdownTimer = setInterval(() => {
    renderRegistrationAvailability();
  }, 15000);
}

init();
