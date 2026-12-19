let currentMode = 'Explain';
let currentChatId = null;
let lastRawAnswer = '';
let allChats = [];
let pendingPdf = null;
let attachedPdfName = '';
let currentUser = null;
let authMode = 'login'; // 'login' | 'signup'

const appMain = document.getElementById('appMain');
const modeButtons = document.querySelectorAll('.mode-btn');
const form = document.getElementById('studyForm');
const input = document.getElementById('questionInput');
const askBtn = document.getElementById('askBtn');
const chatBox = document.getElementById('chatBox');
const historyList = document.getElementById('historyList');
const historyCount = document.getElementById('historyCount');
const historySearch = document.getElementById('historySearch');
const newChatBtn = document.getElementById('newChatBtn');
const copyBtn = document.getElementById('copyBtn');
const dbBadge = document.getElementById('dbBadge');
const themeToggle = document.getElementById('themeToggle');
const themeIcon = document.getElementById('themeIcon');

const pdfInput = document.getElementById('pdfInput');
const uploadBtn = document.getElementById('uploadBtn');
const pdfBanner = document.getElementById('pdfBanner');
const pdfNameText = document.getElementById('pdfNameText');
const pdfMetaText = document.getElementById('pdfMetaText');
const removePdfBtn = document.getElementById('removePdfBtn');

// Auth DOM elements
const userMenu = document.getElementById('userMenu');
const userNameBadge = document.getElementById('userNameBadge');
const logoutBtn = document.getElementById('logoutBtn');
const openAuthBtn = document.getElementById('openAuthBtn');
const authModal = document.getElementById('authModal');
const authTitle = document.getElementById('authTitle');
const authSubtitle = document.getElementById('authSubtitle');
const authTabs = document.querySelectorAll('.auth-tab');
const authForm = document.getElementById('authForm');
const nameField = document.getElementById('nameField');
const authName = document.getElementById('authName');
const authEmail = document.getElementById('authEmail');
const authPassword = document.getElementById('authPassword');
const authError = document.getElementById('authError');
const authSubmitBtn = document.getElementById('authSubmitBtn');

const emptyStateHTML = chatBox.innerHTML;

// 1. Theme Toggle (Light / Dark)
if (localStorage.getItem('study-theme') === 'dark') {
  document.body.classList.add('dark');
  themeIcon.textContent = '☀';
}

themeToggle.addEventListener('click', () => {
  const isDark = document.body.classList.toggle('dark');
  themeIcon.textContent = isDark ? '☀' : '☾';
  localStorage.setItem('study-theme', isDark ? 'dark' : 'light');
});

// 2. Auth Modal & Session Flow
function setAuthMode(mode) {
  authMode = mode;
  authError.hidden = true;
  authTabs.forEach((t) => t.classList.toggle('active', t.dataset.authMode === mode));

  if (mode === 'signup') {
    authTitle.textContent = 'Create your account';
    authSubtitle.textContent = 'Keep your personal study chats and PDF notes separate from everyone else.';
    nameField.hidden = false;
    authName.required = true;
    authPassword.autocomplete = 'new-password';
    authSubmitBtn.textContent = 'Create Account';
  } else {
    authTitle.textContent = 'Welcome back';
    authSubtitle.textContent = 'Sign in to access your private study history and PDF notes.';
    nameField.hidden = true;
    authName.required = false;
    authPassword.autocomplete = 'current-password';
    authSubmitBtn.textContent = 'Log In';
  }
}

authTabs.forEach((tab) => {
  tab.addEventListener('click', () => setAuthMode(tab.dataset.authMode));
});

function showAuthError(msg) {
  authError.textContent = msg;
  authError.hidden = false;
}

function applySignedInState(user) {
  currentUser = user;
  userNameBadge.textContent = user.name;
  userMenu.hidden = false;
  openAuthBtn.hidden = true;
  authModal.hidden = true;
  appMain.classList.remove('locked');
  authForm.reset();
  authError.hidden = true;
  loadChatHistory();
}

function applySignedOutState() {
  currentUser = null;
  allChats = [];
  currentChatId = null;
  lastRawAnswer = '';
  pendingPdf = null;
  attachedPdfName = '';

  userMenu.hidden = true;
  openAuthBtn.hidden = false;
  copyBtn.hidden = true;
  hidePdfBanner();
  chatBox.innerHTML = emptyStateHTML;
  bindChips();
  renderChatList('');

  appMain.classList.add('locked');
  authModal.hidden = false;
}

openAuthBtn.addEventListener('click', () => {
  authModal.hidden = false;
  appMain.classList.add('locked');
});

authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  authError.hidden = true;
  authSubmitBtn.disabled = true;
  authSubmitBtn.textContent = authMode === 'signup' ? 'Creating account...' : 'Signing in...';

  const endpoint = authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
  const payload =
    authMode === 'signup'
      ? { name: authName.value.trim(), email: authEmail.value.trim(), password: authPassword.value }
      : { email: authEmail.value.trim(), password: authPassword.value };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showAuthError(data.error || 'Authentication failed.');
      return;
    }

    applySignedInState(data.user);
  } catch {
    showAuthError('Could not reach the server. Please try again.');
  } finally {
    authSubmitBtn.disabled = false;
    authSubmitBtn.textContent = authMode === 'signup' ? 'Create Account' : 'Log In';
  }
});

logoutBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
  } finally {
    setAuthMode('login');
    applySignedOutState();
  }
});

async function checkAuth() {
  try {
    const res = await fetch('/api/auth/me');
    const data = await res.json();
    if (data.user) {
      applySignedInState(data.user);
    } else {
      applySignedOutState();
    }
  } catch {
    applySignedOutState();
  }
}

// 3. Mode Switching
function setMode(mode) {
  currentMode = mode;
  modeButtons.forEach((b) => {
    const isMatch = b.dataset.mode === mode;
    b.classList.toggle('active', isMatch);
    b.setAttribute('aria-selected', String(isMatch));
  });
}

modeButtons.forEach((btn) => {
  btn.addEventListener('click', () => setMode(btn.dataset.mode));
});

// 4. PDF Banner Helpers & Upload Flow
function showPdfBanner(name, meta = '') {
  pdfNameText.textContent = name;
  pdfMetaText.textContent = meta;
  pdfBanner.hidden = false;
  input.placeholder = `Ask anything about ${name}...`;
}

function hidePdfBanner() {
  pdfNameText.textContent = '';
  pdfMetaText.textContent = '';
  pdfBanner.hidden = true;
  input.placeholder = currentChatId
    ? 'Ask a follow-up question...'
    : 'Ask anything or upload a PDF note...';
}

uploadBtn.addEventListener('click', () => pdfInput.click());

pdfInput.addEventListener('change', async () => {
  const file = pdfInput.files?.[0];
  if (!file) return;

  if (!file.name.toLowerCase().endsWith('.pdf')) {
    alert('Please select a PDF file.');
    pdfInput.value = '';
    return;
  }

  if (file.size > 10 * 1024 * 1024) {
    alert('PDF must be smaller than 10 MB.');
    pdfInput.value = '';
    return;
  }

  uploadBtn.disabled = true;
  showPdfBanner(file.name, 'Reading PDF...');

  try {
    const formData = new FormData();
    formData.append('pdf', file);

    const res = await fetch('/api/upload-pdf', {
      method: 'POST',
      body: formData
    });

    if (res.status === 401) {
      applySignedOutState();
      return;
    }

    const data = await res.json();
    if (!res.ok) {
      hidePdfBanner();
      alert(data.error || 'Could not read PDF.');
      return;
    }

    pendingPdf = data;
    const pageLabel = `${data.pages} ${data.pages === 1 ? 'page' : 'pages'}`;
    showPdfBanner(data.pdfName, data.truncated ? `${pageLabel} • first part loaded` : pageLabel);
    input.focus();
  } catch {
    hidePdfBanner();
    alert('Could not upload PDF. Make sure the server is running.');
  } finally {
    uploadBtn.disabled = false;
    pdfInput.value = '';
  }
});

removePdfBtn.addEventListener('click', async () => {
  if (pendingPdf) {
    pendingPdf = null;
    if (attachedPdfName) {
      showPdfBanner(attachedPdfName, 'Attached');
    } else {
      hidePdfBanner();
    }
    return;
  }

  if (currentChatId && attachedPdfName) {
    try {
      const res = await fetch(`/api/chats/${currentChatId}/pdf`, { method: 'DELETE' });
      if (res.status === 401) {
        applySignedOutState();
        return;
      }
      attachedPdfName = '';
      hidePdfBanner();
      await loadChatHistory();
    } catch {
      alert('Could not remove PDF from chat.');
    }
  }
});

// 5. Quick Topic Chips
function bindChips() {
  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      input.value = chip.dataset.topic;
      if (typeof form.requestSubmit === 'function') {
        form.requestSubmit();
      } else {
        form.dispatchEvent(new Event('submit', { cancelable: true }));
      }
    });
  });
}
bindChips();

// 6. Start a New Chat
function startNewChat() {
  currentChatId = null;
  lastRawAnswer = '';
  pendingPdf = null;
  attachedPdfName = '';
  copyBtn.hidden = true;
  hidePdfBanner();
  chatBox.innerHTML = emptyStateHTML;
  bindChips();
  renderChatList(historySearch.value);
  input.focus();
}

newChatBtn.addEventListener('click', startNewChat);

// 7. Lightweight Markdown Formatter
function formatMarkdown(text) {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const lines = escaped.split('\n');
  let html = '';
  let listType = null;

  const closeList = () => {
    if (listType) {
      html += `</${listType}>`;
      listType = null;
    }
  };

  for (const rawLine of lines) {
    let line = rawLine.trim();

    if (!line) {
      closeList();
      continue;
    }

    line = line
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');

    if (line.startsWith('### ') || line.startsWith('## ') || line.startsWith('# ')) {
      closeList();
      html += `<h3>${line.replace(/^#+\s*/, '')}</h3>`;
    } else if (/^[-*]\s+/.test(line)) {
      if (listType !== 'ul') {
        closeList();
        html += '<ul>';
        listType = 'ul';
      }
      html += `<li>${line.replace(/^[-*]\s+/, '')}</li>`;
    } else if (/^\d+\.\s+/.test(line)) {
      if (listType !== 'ol') {
        closeList();
        html += '<ol>';
        listType = 'ol';
      }
      html += `<li>${line.replace(/^\d+\.\s+/, '')}</li>`;
    } else {
      closeList();
      html += `<p>${line}</p>`;
    }
  }

  closeList();
  return `<div class="ai-output">${html}</div>`;
}

// 8. Helper: Add a Message Bubble to Chat Box
function appendMessage(role, content, mode = currentMode) {
  const emptyEl = chatBox.querySelector('.empty-state');
  if (emptyEl) emptyEl.remove();

  const row = document.createElement('div');
  row.className = `msg-row ${role}`;

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  meta.textContent = role === 'user' ? `You • ${mode}` : 'Study Partner';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';

  if (role === 'user') {
    bubble.textContent = content;
  } else {
    bubble.innerHTML = content ? formatMarkdown(content) : '';
  }

  row.appendChild(meta);
  row.appendChild(bubble);
  chatBox.appendChild(row);
  chatBox.scrollTop = chatBox.scrollHeight;

  return bubble;
}

// 9. Copy Latest AI Answer
copyBtn.addEventListener('click', async () => {
  if (!lastRawAnswer) return;
  try {
    await navigator.clipboard.writeText(lastRawAnswer);
    copyBtn.textContent = 'Copied!';
    setTimeout(() => {
      copyBtn.textContent = 'Copy Last';
    }, 1500);
  } catch {
    copyBtn.textContent = 'Failed';
  }
});

// 10. Submit Message & Stream Reply Live
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentUser) {
    applySignedOutState();
    return;
  }

  const question = input.value.trim();
  if (!question) return;

  const pdfToAttach = pendingPdf;

  input.value = '';
  askBtn.disabled = true;
  askBtn.textContent = 'Thinking...';

  appendMessage('user', question, currentMode);
  const aiBubble = appendMessage('assistant', '', currentMode);
  aiBubble.innerHTML = `
    <div class="loading-state">
      <div class="spinner"></div>
      <span>Generating your ${currentMode.toLowerCase()}...</span>
    </div>
  `;

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chatId: currentChatId,
        pdfId: pdfToAttach?.pdfId || null,
        question,
        mode: currentMode
      })
    });

    if (res.status === 401) {
      applySignedOutState();
      return;
    }

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      aiBubble.innerHTML = `<p style="color: var(--danger);">${data.error || 'Something went wrong.'}</p>`;
      return;
    }

    const returnedChatId = res.headers.get('X-Chat-Id');
    if (returnedChatId) {
      currentChatId = returnedChatId;
    }

    if (pdfToAttach) {
      attachedPdfName = pdfToAttach.pdfName;
      pendingPdf = null;
      showPdfBanner(attachedPdfName, 'Attached');
    } else if (!attachedPdfName) {
      input.placeholder = 'Ask a follow-up question...';
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let fullText = '';
    let renderScheduled = false;

    const scheduleRender = () => {
      if (renderScheduled) return;
      renderScheduled = true;
      requestAnimationFrame(() => {
        aiBubble.innerHTML = formatMarkdown(fullText);
        chatBox.scrollTop = chatBox.scrollHeight;
        renderScheduled = false;
      });
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      fullText += decoder.decode(value, { stream: true });
      scheduleRender();
    }

    fullText += decoder.decode();
    aiBubble.innerHTML = formatMarkdown(fullText);
    lastRawAnswer = fullText;
    copyBtn.hidden = false;
    chatBox.scrollTop = chatBox.scrollHeight;

    await loadChatHistory();
  } catch {
    aiBubble.innerHTML = '<p style="color: var(--danger);">Could not reach the server. Make sure npm start is running.</p>';
  } finally {
    askBtn.disabled = false;
    askBtn.textContent = 'Ask';
  }
});

// 11. Open a Saved Chat from History Sidebar
async function openChat(chatId) {
  try {
    const res = await fetch(`/api/chats/${chatId}`);
    if (res.status === 401) {
      applySignedOutState();
      return;
    }
    if (!res.ok) return;
    const chat = await res.json();

    currentChatId = chat._id;
    pendingPdf = null;
    attachedPdfName = chat.pdfName || '';
    setMode(chat.mode || 'Explain');
    chatBox.innerHTML = '';
    lastRawAnswer = '';

    for (const msg of chat.messages || []) {
      appendMessage(msg.role, msg.content, msg.mode || chat.mode);
      if (msg.role === 'assistant') {
        lastRawAnswer = msg.content;
      }
    }

    copyBtn.hidden = !lastRawAnswer;
    if (attachedPdfName) {
      showPdfBanner(attachedPdfName, 'Attached');
    } else {
      hidePdfBanner();
    }

    renderChatList(historySearch.value);
  } catch {
    console.error('Could not open chat.');
  }
}

// 12. Format Short Timestamp
function formatTime(isoDate) {
  if (!isoDate) return '';
  const d = new Date(isoDate);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  return isToday
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

// 13. Render Sidebar Chat List (with Search Filter)
function renderChatList(filterText = '') {
  const query = filterText.trim().toLowerCase();
  const filtered = query
    ? allChats.filter(
        (c) =>
          c.title.toLowerCase().includes(query) ||
          (c.mode || '').toLowerCase().includes(query) ||
          (c.pdfName || '').toLowerCase().includes(query)
      )
    : allChats;

  historyCount.textContent = allChats.length;
  historyList.innerHTML = '';

  if (!filtered.length) {
    const li = document.createElement('li');
    li.className = 'history-empty';
    li.textContent = query ? 'No matching chats found.' : 'Your saved chats will appear here.';
    historyList.appendChild(li);
    return;
  }

  filtered.forEach((chat) => {
    const li = document.createElement('li');
    li.className = 'history-item';
    if (chat._id === currentChatId) li.classList.add('active-chat');

    const content = document.createElement('div');
    content.className = 'history-content';

    const topMeta = document.createElement('div');
    topMeta.className = 'history-top-meta';

    const modeEl = document.createElement('span');
    modeEl.className = 'history-mode';
    modeEl.textContent = chat.mode || 'Explain';

    const timeEl = document.createElement('span');
    timeEl.className = 'history-time';
    timeEl.textContent = formatTime(chat.updatedAt);

    topMeta.appendChild(modeEl);
    topMeta.appendChild(timeEl);

    const titleEl = document.createElement('div');
    titleEl.className = 'history-question';
    titleEl.textContent = chat.title;

    content.appendChild(topMeta);
    content.appendChild(titleEl);

    if (chat.pdfName) {
      const pdfTagEl = document.createElement('div');
      pdfTagEl.className = 'history-pdf-tag';
      pdfTagEl.textContent = `PDF: ${chat.pdfName}`;
      content.appendChild(pdfTagEl);
    }

    content.addEventListener('click', () => openChat(chat._id));

    const delBtn = document.createElement('button');
    delBtn.className = 'delete-btn';
    delBtn.title = 'Delete chat';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const res = await fetch(`/api/chats/${chat._id}`, { method: 'DELETE' });
      if (res.status === 401) {
        applySignedOutState();
        return;
      }
      if (currentChatId === chat._id) {
        startNewChat();
      }
      await loadChatHistory();
    });

    li.appendChild(content);
    li.appendChild(delBtn);
    historyList.appendChild(li);
  });
}

historySearch.addEventListener('input', (e) => renderChatList(e.target.value));

async function loadChatHistory() {
  try {
    const res = await fetch('/api/chats');
    if (res.status === 401) {
      applySignedOutState();
      return;
    }
    const chats = await res.json();
    allChats = Array.isArray(chats) ? chats : [];
    renderChatList(historySearch.value);
  } catch {
    historyList.innerHTML = '<li class="history-empty">Could not load chat history.</li>';
  }
}

// 14. Check Server & Database Status
async function checkStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    dbBadge.textContent = data.database === 'MongoDB Atlas' ? 'MongoDB Connected' : 'Local Mode';
  } catch {
    dbBadge.textContent = 'Offline';
  }
}

checkStatus();
checkAuth();