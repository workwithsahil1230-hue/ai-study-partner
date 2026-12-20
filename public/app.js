let currentMode = 'Explain';
let currentChatId = null;
let currentChatTitle = '';
let currentChatMessages = [];
let lastRawAnswer = '';
let allChats = [];
let pendingPdf = null;
let attachedPdfName = '';
let pendingImage = null; // { imageId, imageName, previewUrl }
let currentUser = null;
let authMode = 'login';

// Web Speech API state
let recognition = null;
let isListening = false;
let activeSpeakBtn = null;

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
const exportPdfBtn = document.getElementById('exportPdfBtn');
const dbBadge = document.getElementById('dbBadge');
const themeToggle = document.getElementById('themeToggle');
const themeIcon = document.getElementById('themeIcon');

// Mobile Drawer DOM
const historyDrawerBtn = document.getElementById('historyDrawerBtn');
const drawerBadge = document.getElementById('drawerBadge');
const closeDrawerBtn = document.getElementById('closeDrawerBtn');
const drawerBackdrop = document.getElementById('drawerBackdrop');
const historySidebar = document.getElementById('historySidebar');

// PDF & Image Upload DOM
const pdfInput = document.getElementById('pdfInput');
const uploadBtn = document.getElementById('uploadBtn');
const pdfBanner = document.getElementById('pdfBanner');
const pdfNameText = document.getElementById('pdfNameText');
const pdfMetaText = document.getElementById('pdfMetaText');
const removePdfBtn = document.getElementById('removePdfBtn');

const imageInput = document.getElementById('imageInput');
const uploadImageBtn = document.getElementById('uploadImageBtn');
const imageBanner = document.getElementById('imageBanner');
const imagePreview = document.getElementById('imagePreview');
const imageNameText = document.getElementById('imageNameText');
const imageMetaText = document.getElementById('imageMetaText');
const removeImageBtn = document.getElementById('removeImageBtn');
const micBtn = document.getElementById('micBtn');

// Auth DOM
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

// ============================================================================
// SMART AUTO-SCROLL (Respects Manual Scroll Up on PC & Mobile)
// ============================================================================
let autoScrollEnabled = true;

function isNearBottom(el, threshold = 80) {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
}

function scrollChatToBottom(force = false) {
  if (!force && !autoScrollEnabled) return;
  chatBox.scrollTop = chatBox.scrollHeight;
}

chatBox.addEventListener(
  'scroll',
  () => {
    autoScrollEnabled = isNearBottom(chatBox);
  },
  { passive: true }
);

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setHasChatState(hasChat) {
  document.body.classList.toggle('has-chat', Boolean(hasChat));
}

// ============================================================================
// 1. MOBILE DRAWER CONTROLS (Auto-resets cleanly when switching to PC width)
// ============================================================================
function openHistoryDrawer() {
  historySidebar.classList.add('open');
  drawerBackdrop.hidden = false;
  document.body.classList.add('drawer-open');
}

function closeHistoryDrawer() {
  historySidebar.classList.remove('open');
  drawerBackdrop.hidden = true;
  document.body.classList.remove('drawer-open');
}

historyDrawerBtn.addEventListener('click', openHistoryDrawer);
closeDrawerBtn.addEventListener('click', closeHistoryDrawer);
drawerBackdrop.addEventListener('click', closeHistoryDrawer);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && historySidebar.classList.contains('open')) {
    closeHistoryDrawer();
  }
});

window.addEventListener('resize', () => {
  if (window.innerWidth > 900 && historySidebar.classList.contains('open')) {
    closeHistoryDrawer();
  }
});

// ============================================================================
// 2. THEME TOGGLE (Light / Dark + Mobile Browser Status Bar Color)
// ============================================================================
function syncThemeMeta(isDark) {
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', isDark ? '#000000' : '#fbfbfd');
  }
}

if (localStorage.getItem('study-theme') === 'dark') {
  document.body.classList.add('dark');
  themeIcon.textContent = '☀';
  syncThemeMeta(true);
}

themeToggle.addEventListener('click', () => {
  const isDark = document.body.classList.toggle('dark');
  themeIcon.textContent = isDark ? '☀' : '☾';
  localStorage.setItem('study-theme', isDark ? 'dark' : 'light');
  syncThemeMeta(isDark);
});

// ============================================================================
// 3. VOICE INPUT (Speech-to-Text) & READ-ALOUD (Text-to-Speech)
// ============================================================================
function stopSpeaking() {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  if (activeSpeakBtn) {
    activeSpeakBtn.textContent = 'Listen';
    activeSpeakBtn.classList.remove('speaking');
    activeSpeakBtn = null;
  }
}

function getSpokenText(rawText) {
  const interactive = tryParseInteractivePayload(rawText);
  if (interactive?.type === 'quiz') {
    const parts = [`Quiz on ${interactive.topic || 'your topic'}.`];
    interactive.questions.forEach((q, idx) => {
      parts.push(`Question ${idx + 1}: ${q.question}`);
      (q.options || []).forEach((opt, i) => {
        parts.push(`Option ${String.fromCharCode(65 + i)}: ${opt}.`);
      });
    });
    return parts.join(' ');
  }
  if (interactive?.type === 'flashcards') {
    const parts = [`Flashcards for ${interactive.topic || 'your topic'}.`];
    interactive.cards.forEach((c, idx) => {
      parts.push(`Card ${idx + 1}. Question: ${c.front}. Answer: ${c.back}.`);
    });
    return parts.join(' ');
  }
  return String(rawText || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*`_>~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function toggleSpeak(rawText, btn) {
  if (!('speechSynthesis' in window)) {
    alert('Read-Aloud is not supported in this browser.');
    return;
  }

  if (activeSpeakBtn === btn) {
    stopSpeaking();
    return;
  }

  stopSpeaking();

  const text = getSpokenText(rawText);
  if (!text) return;

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 1.02;
  utterance.onend = () => stopSpeaking();
  utterance.onerror = () => stopSpeaking();

  activeSpeakBtn = btn;
  btn.textContent = 'Stop';
  btn.classList.add('speaking');
  window.speechSynthesis.speak(utterance);
}

const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;

if (SpeechRecognitionAPI) {
  recognition = new SpeechRecognitionAPI();
  recognition.lang = 'en-US';
  recognition.interimResults = true;
  recognition.continuous = false;

  let baseInputText = '';

  recognition.onstart = () => {
    isListening = true;
    baseInputText = input.value.trim();
    micBtn.classList.add('listening');
    micBtn.title = 'Stop listening';
    input.placeholder = 'Listening... speak your question';
  };

  recognition.onresult = (event) => {
    let transcript = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      transcript += event.results[i][0].transcript;
    }
    input.value = baseInputText ? `${baseInputText} ${transcript.trim()}` : transcript.trim();
  };

  recognition.onerror = (event) => {
    if (event.error === 'not-allowed') {
      alert('Microphone permission was denied. Allow mic access in your browser settings to use Voice Input.');
    }
    stopListening();
  };

  recognition.onend = () => stopListening();
} else {
  micBtn.title = 'Voice input requires Chrome, Edge, or Safari';
}

function stopListening() {
  isListening = false;
  micBtn.classList.remove('listening');
  micBtn.title = 'Voice input (speak your question)';
  updateInputPlaceholder();
}

micBtn.addEventListener('click', () => {
  if (!recognition) {
    alert('Voice input is not supported in this browser. Try Chrome or Edge.');
    return;
  }
  if (isListening) {
    recognition.stop();
  } else {
    stopSpeaking();
    try {
      recognition.start();
    } catch {
      stopListening();
    }
  }
});

// ============================================================================
// 4. AUTH MODAL & SESSION FLOW
// ============================================================================
function setAuthMode(mode) {
  authMode = mode;
  authError.hidden = true;
  authTabs.forEach((t) => t.classList.toggle('active', t.dataset.authMode === mode));

  if (mode === 'signup') {
    authTitle.textContent = 'Create your account';
    authSubtitle.textContent = 'Keep your personal study chats, quizzes, and notes separate from everyone else.';
    nameField.hidden = false;
    authName.required = true;
    authPassword.autocomplete = 'new-password';
    authSubmitBtn.textContent = 'Create Account';
  } else {
    authTitle.textContent = 'Welcome back';
    authSubtitle.textContent = 'Sign in to access your private study history and notes.';
    nameField.hidden = true;
    authName.required = false;
    authPassword.autocomplete = 'current-password';
    authSubmitBtn.textContent = 'Log In';
  }
}

authTabs.forEach((tab) => tab.addEventListener('click', () => setAuthMode(tab.dataset.authMode)));

function showAuthError(msg) {
  authError.textContent = msg;
  authError.hidden = false;
}

function applySignedInState(user) {
  currentUser = user;
  userNameBadge.textContent = user.name;
  userMenu.hidden = false;
  historyDrawerBtn.hidden = false;
  openAuthBtn.hidden = true;
  authModal.hidden = true;
  appMain.classList.remove('locked');
  authForm.reset();
  authError.hidden = true;
  loadChatHistory();
  window.dispatchEvent(new CustomEvent('study-auth-changed', { detail: { user } }));
}

function applySignedOutState() {
  stopSpeaking();
  closeHistoryDrawer();
  if (recognition && isListening) recognition.stop();
  clearPendingImage();

  currentUser = null;
  allChats = [];
  currentChatId = null;
  currentChatTitle = '';
  currentChatMessages = [];
  lastRawAnswer = '';
  pendingPdf = null;
  attachedPdfName = '';
  autoScrollEnabled = true;

  userMenu.hidden = true;
  historyDrawerBtn.hidden = true;
  openAuthBtn.hidden = false;
  copyBtn.hidden = true;
  exportPdfBtn.hidden = true;
  hidePdfBanner();
  setHasChatState(false);
  chatBox.innerHTML = emptyStateHTML;
  bindChips();
  renderChatList('');

  appMain.classList.add('locked');
  authModal.hidden = false;
  window.dispatchEvent(new CustomEvent('study-auth-changed', { detail: { user: null } }));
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
    if (data.user) applySignedInState(data.user);
    else applySignedOutState();
  } catch {
    applySignedOutState();
  }
}

// ============================================================================
// 5. MODE SWITCHING & PLACEHOLDERS
// ============================================================================
function updateInputPlaceholder() {
  if (pendingImage) {
    input.placeholder = `Ask about ${pendingImage.imageName} (or tap Ask)...`;
  } else if (pendingPdf) {
    input.placeholder = `Ask anything about ${pendingPdf.pdfName}...`;
  } else if (attachedPdfName) {
    input.placeholder = `Ask anything about ${attachedPdfName}...`;
  } else if (currentChatId) {
    input.placeholder = 'Ask a follow-up question...';
  } else {
    input.placeholder = 'Ask, speak, or upload PDF / notes...';
  }
}

function setMode(mode) {
  currentMode = mode;
  modeButtons.forEach((b) => {
    if (!b.dataset.mode) return;
    const isMatch = b.dataset.mode === mode;
    b.classList.toggle('active', isMatch);
    b.setAttribute('aria-selected', String(isMatch));
  });
}

modeButtons.forEach((btn) => {
  if (btn.dataset.mode) {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  }
});

// ============================================================================
// 6. PDF UPLOAD & IMAGE (GEMINI VISION) UPLOAD
// ============================================================================
function showPdfBanner(name, meta = '') {
  pdfNameText.textContent = name;
  pdfMetaText.textContent = meta;
  pdfBanner.hidden = false;
  updateInputPlaceholder();
}

function hidePdfBanner() {
  pdfNameText.textContent = '';
  pdfMetaText.textContent = '';
  pdfBanner.hidden = true;
  updateInputPlaceholder();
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

    const res = await fetch('/api/upload-pdf', { method: 'POST', body: formData });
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
    showPdfBanner(data.pdfName, data.truncated ? `${pageLabel} • first part` : pageLabel);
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
    if (attachedPdfName) showPdfBanner(attachedPdfName, 'Attached');
    else hidePdfBanner();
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

function clearPendingImage() {
  if (pendingImage?.previewUrl) {
    URL.revokeObjectURL(pendingImage.previewUrl);
  }
  pendingImage = null;
  imagePreview.removeAttribute('src');
  imageNameText.textContent = '';
  imageMetaText.textContent = '';
  imageBanner.hidden = true;
  updateInputPlaceholder();
}

uploadImageBtn.addEventListener('click', () => imageInput.click());

imageInput.addEventListener('change', async () => {
  const file = imageInput.files?.[0];
  if (!file) return;

  if (!file.type.startsWith('image/')) {
    alert('Please select a JPG, PNG, WEBP, or GIF image.');
    imageInput.value = '';
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    alert('Image must be smaller than 8 MB.');
    imageInput.value = '';
    return;
  }

  clearPendingImage();
  const previewUrl = URL.createObjectURL(file);
  imagePreview.src = previewUrl;
  imageNameText.textContent = file.name;
  imageMetaText.textContent = 'Uploading...';
  imageBanner.hidden = false;
  uploadImageBtn.disabled = true;

  try {
    const formData = new FormData();
    formData.append('image', file);

    const res = await fetch('/api/upload-image', { method: 'POST', body: formData });
    if (res.status === 401) {
      clearPendingImage();
      applySignedOutState();
      return;
    }

    const data = await res.json();
    if (!res.ok) {
      URL.revokeObjectURL(previewUrl);
      clearPendingImage();
      alert(data.error || 'Could not upload image.');
      return;
    }

    pendingImage = { imageId: data.imageId, imageName: data.imageName, previewUrl };
    imageMetaText.textContent = 'Ready';
    updateInputPlaceholder();
    input.focus();
  } catch {
    URL.revokeObjectURL(previewUrl);
    clearPendingImage();
    alert('Could not upload image. Make sure the server is running.');
  } finally {
    uploadImageBtn.disabled = false;
    imageInput.value = '';
  }
});

removeImageBtn.addEventListener('click', clearPendingImage);

// ============================================================================
// 7. QUICK CHIPS & NEW CHAT
// ============================================================================
function bindChips() {
  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      input.value = chip.dataset.topic;
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { cancelable: true }));
    });
  });
}
bindChips();

function startNewChat() {
  stopSpeaking();
  closeHistoryDrawer();
  clearPendingImage();
  currentChatId = null;
  currentChatTitle = '';
  currentChatMessages = [];
  lastRawAnswer = '';
  pendingPdf = null;
  attachedPdfName = '';
  autoScrollEnabled = true;
  copyBtn.hidden = true;
  exportPdfBtn.hidden = true;
  hidePdfBanner();
  setHasChatState(false);
  chatBox.innerHTML = emptyStateHTML;
  bindChips();
  renderChatList(historySearch.value);
  if (window.innerWidth > 900) input.focus();
}

newChatBtn.addEventListener('click', startNewChat);

// ============================================================================
// 8. MARKDOWN + INTERACTIVE QUIZ + 3D FLIPPABLE FLASHCARDS (WITH SWIPE)
// ============================================================================
function formatMarkdown(text) {
  const escaped = escapeHtml(text);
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
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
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
window.formatMarkdown = formatMarkdown;

function tryParseInteractivePayload(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    if (parsed?.type === 'quiz' && Array.isArray(parsed.questions) && parsed.questions.length > 0) {
      return parsed;
    }
    if (parsed?.type === 'flashcards' && Array.isArray(parsed.cards) && parsed.cards.length > 0) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function buildQuizElement(data) {
  const widget = document.createElement('div');
  widget.className = 'quiz-widget';

  const total = data.questions.length;
  let score = 0;
  let answeredCount = 0;

  const header = document.createElement('div');
  header.className = 'quiz-header';

  const title = document.createElement('div');
  title.className = 'quiz-title';
  title.textContent = data.topic || 'Interactive Quiz';

  const controls = document.createElement('div');
  controls.className = 'quiz-controls';

  const scorePill = document.createElement('span');
  scorePill.className = 'quiz-score-pill';
  scorePill.textContent = `Score: 0 / ${total}`;

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'subtle-btn';
  resetBtn.textContent = 'Retry';

  controls.appendChild(scorePill);
  controls.appendChild(resetBtn);
  header.appendChild(title);
  header.appendChild(controls);
  widget.appendChild(header);

  const cardsWrap = document.createElement('div');
  cardsWrap.style.display = 'flex';
  cardsWrap.style.flexDirection = 'column';
  cardsWrap.style.gap = '12px';

  function renderQuestions() {
    score = 0;
    answeredCount = 0;
    scorePill.textContent = `Score: 0 / ${total}`;
    cardsWrap.innerHTML = '';

    data.questions.forEach((q, qIdx) => {
      const card = document.createElement('div');
      card.className = 'quiz-q-card';

      const qText = document.createElement('div');
      qText.className = 'quiz-q-text';
      qText.textContent = `${qIdx + 1}. ${q.question}`;

      const optionsWrap = document.createElement('div');
      optionsWrap.className = 'quiz-options';

      const expBox = document.createElement('div');
      expBox.className = 'quiz-explanation';
      expBox.hidden = true;
      expBox.textContent = q.explanation || '';

      const optionBtns = [];
      (q.options || []).forEach((optText, optIdx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quiz-option';
        btn.innerHTML = `<span class="quiz-letter">${String.fromCharCode(65 + optIdx)}</span><span>${escapeHtml(optText)}</span>`;

        btn.addEventListener('click', () => {
          optionBtns.forEach((b) => { b.disabled = true; });
          answeredCount++;
          const correctIdx = Number(q.correctIndex);

          if (optIdx === correctIdx) {
            btn.classList.add('correct');
            score++;
          } else {
            btn.classList.add('wrong');
            if (optionBtns[correctIdx]) optionBtns[correctIdx].classList.add('correct');
          }

          scorePill.textContent =
            answeredCount === total
              ? `Final Score: ${score} / ${total}`
              : `Score: ${score} / ${total}`;

          if (q.explanation) expBox.hidden = false;
        });

        optionBtns.push(btn);
        optionsWrap.appendChild(btn);
      });

      card.appendChild(qText);
      card.appendChild(optionsWrap);
      card.appendChild(expBox);
      cardsWrap.appendChild(card);
    });
  }

  resetBtn.addEventListener('click', renderQuestions);
  renderQuestions();
  widget.appendChild(cardsWrap);
  return widget;
}

function buildFlashcardsElement(data) {
  const deck = document.createElement('div');
  deck.className = 'flashcard-deck';

  const cards = data.cards;
  let currentIndex = 0;
  let isListView = false;

  const header = document.createElement('div');
  header.className = 'fc-header';

  const title = document.createElement('div');
  title.className = 'fc-title';
  title.textContent = data.topic || 'Flashcards';

  const viewBtn = document.createElement('button');
  viewBtn.type = 'button';
  viewBtn.className = 'subtle-btn';
  viewBtn.textContent = 'List All';

  header.appendChild(title);
  header.appendChild(viewBtn);
  deck.appendChild(header);

  const bodyWrap = document.createElement('div');
  deck.appendChild(bodyWrap);

  function renderView() {
    bodyWrap.innerHTML = '';

    if (isListView) {
      const grid = document.createElement('div');
      grid.className = 'fc-list-grid';
      cards.forEach((card, idx) => {
        const item = document.createElement('div');
        item.className = 'fc-list-item';
        item.innerHTML = `
          <div class="fc-list-q">${idx + 1}. ${escapeHtml(card.front)}</div>
          <div class="fc-list-a">${escapeHtml(card.back)}</div>
        `;
        grid.appendChild(item);
      });
      bodyWrap.appendChild(grid);
      return;
    }

    const active = cards[currentIndex];
    const stage = document.createElement('div');
    stage.className = 'fc-stage';

    const inner = document.createElement('div');
    inner.className = 'fc-inner';
    inner.innerHTML = `
      <div class="fc-face front">
        <span class="fc-side-tag">Question</span>
        <div class="fc-body">${escapeHtml(active.front)}</div>
        <span class="fc-hint">Tap to flip • Swipe for next</span>
      </div>
      <div class="fc-face back">
        <span class="fc-side-tag">Answer</span>
        <div class="fc-body">${escapeHtml(active.back)}</div>
        <span class="fc-hint">Tap to flip back</span>
      </div>
    `;

    let touchStartX = 0;
    let swiped = false;

    stage.addEventListener(
      'touchstart',
      (e) => {
        touchStartX = e.changedTouches[0].clientX;
        swiped = false;
      },
      { passive: true }
    );

    stage.addEventListener(
      'touchend',
      (e) => {
        const dx = e.changedTouches[0].clientX - touchStartX;
        if (Math.abs(dx) > 45) {
          swiped = true;
          if (dx < 0 && currentIndex < cards.length - 1) {
            currentIndex++;
            renderView();
          } else if (dx > 0 && currentIndex > 0) {
            currentIndex--;
            renderView();
          }
        }
      },
      { passive: true }
    );

    stage.addEventListener('click', () => {
      if (swiped) {
        swiped = false;
        return;
      }
      inner.classList.toggle('flipped');
    });

    stage.appendChild(inner);

    const nav = document.createElement('div');
    nav.className = 'fc-nav';
    nav.style.marginTop = '12px';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'subtle-btn';
    prevBtn.textContent = '← Prev';
    prevBtn.disabled = currentIndex === 0;
    prevBtn.addEventListener('click', () => {
      if (currentIndex > 0) {
        currentIndex--;
        renderView();
      }
    });

    const counter = document.createElement('span');
    counter.className = 'fc-counter';
    counter.textContent = `Card ${currentIndex + 1} of ${cards.length}`;

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'subtle-btn';
    nextBtn.textContent = 'Next →';
    nextBtn.disabled = currentIndex === cards.length - 1;
    nextBtn.addEventListener('click', () => {
      if (currentIndex < cards.length - 1) {
        currentIndex++;
        renderView();
      }
    });

    nav.appendChild(prevBtn);
    nav.appendChild(counter);
    nav.appendChild(nextBtn);

    bodyWrap.appendChild(stage);
    bodyWrap.appendChild(nav);
  }

  viewBtn.addEventListener('click', () => {
    isListView = !isListView;
    viewBtn.textContent = isListView ? 'Flip Mode' : 'List All';
    renderView();
  });

  renderView();
  return deck;
}

function renderAssistantContent(bubble, rawText) {
  const interactive = tryParseInteractivePayload(rawText);
  bubble.innerHTML = '';
  if (interactive?.type === 'quiz') {
    bubble.appendChild(buildQuizElement(interactive));
  } else if (interactive?.type === 'flashcards') {
    bubble.appendChild(buildFlashcardsElement(interactive));
  } else {
    bubble.innerHTML = formatMarkdown(rawText);
  }
}

// ============================================================================
// 9. APPEND MESSAGE BUBBLE (with Read-Aloud Button on Assistant Messages)
// ============================================================================
function appendMessage(role, content, mode = currentMode, attachmentName = '') {
  const emptyEl = chatBox.querySelector('.empty-state');
  if (emptyEl) emptyEl.remove();
  setHasChatState(true);

  const row = document.createElement('div');
  row.className = `msg-row ${role}`;

  const header = document.createElement('div');
  header.className = 'msg-header';

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  meta.textContent = role === 'user' ? `You • ${mode}` : 'Study Partner';
  header.appendChild(meta);

  let speakBtn = null;
  if (role === 'assistant') {
    speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'speak-btn';
    speakBtn.textContent = 'Listen';
    speakBtn.hidden = !content;
    if (content) {
      speakBtn.addEventListener('click', () => toggleSpeak(content, speakBtn));
    }
    header.appendChild(speakBtn);
  }

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';

  if (role === 'user') {
    if (attachmentName) {
      const pill = document.createElement('div');
      pill.className = 'msg-attachment-pill';
      pill.textContent = `Image: ${attachmentName}`;
      bubble.appendChild(pill);
    }
    const textDiv = document.createElement('div');
    textDiv.textContent = content;
    bubble.appendChild(textDiv);
  } else if (content) {
    renderAssistantContent(bubble, content);
  }

  row.appendChild(header);
  row.appendChild(bubble);
  chatBox.appendChild(row);
  scrollChatToBottom(role === 'user');

  return { bubble, speakBtn };
}

// ============================================================================
// 10. EXPORT STUDY NOTES AS PDF (One-Click Download + Print Fallback)
// ============================================================================
function buildPrintableHtml() {
  const titleText = currentChatTitle || currentChatMessages[0]?.content?.slice(0, 60) || 'Study Notes';
  const dateStr = new Date().toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' });

  const blocks = currentChatMessages.map((msg) => {
    if (msg.role === 'user') {
      const imgNote = msg.attachmentName
        ? `<div style="font-size:11px;color:#6e6e73;margin-bottom:4px;">Attached Image: ${escapeHtml(msg.attachmentName)}</div>`
        : '';
      return `
        <div style="margin:18px 0 8px;padding:12px 14px;background:#f5f5f7;border-radius:10px;border-left:4px solid #0071e3;">
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#0071e3;margin-bottom:4px;">Question • ${escapeHtml(msg.mode || 'Explain')}</div>
          ${imgNote}
          <div style="font-size:14px;font-weight:600;color:#1d1d1f;">${escapeHtml(msg.content)}</div>
        </div>`;
    }

    const interactive = tryParseInteractivePayload(msg.content);
    let bodyHtml = '';

    if (interactive?.type === 'quiz') {
      const qHtml = interactive.questions.map((q, idx) => {
        const opts = (q.options || [])
          .map((o, i) => `<li style="margin-bottom:3px;"><strong>${String.fromCharCode(65 + i)}.</strong> ${escapeHtml(o)}</li>`)
          .join('');
        return `<div style="margin-bottom:12px;">
          <p style="font-weight:600;margin-bottom:4px;">${idx + 1}. ${escapeHtml(q.question)}</p>
          <ul style="list-style:none;padding-left:10px;">${opts}</ul>
        </div>`;
      }).join('');

      const keyHtml = interactive.questions.map((q, idx) => {
        const letter = String.fromCharCode(65 + Number(q.correctIndex));
        return `<li style="margin-bottom:4px;"><strong>Q${idx + 1}: ${letter}</strong> — ${escapeHtml(q.explanation || '')}</li>`;
      }).join('');

      bodyHtml = `
        <h3 style="font-size:16px;margin:0 0 10px;">Quiz: ${escapeHtml(interactive.topic || '')}</h3>
        ${qHtml}
        <div style="margin-top:10px;padding:10px 12px;background:#f5f5f7;border-radius:8px;">
          <div style="font-weight:700;margin-bottom:4px;">Answer Key</div>
          <ul style="margin-left:16px;">${keyHtml}</ul>
        </div>`;
    } else if (interactive?.type === 'flashcards') {
      const cHtml = interactive.cards.map((c, idx) => `
        <div style="margin-bottom:10px;padding:10px 12px;border:1px solid #e5e5ea;border-radius:8px;page-break-inside:avoid;">
          <div style="font-weight:700;color:#1d1d1f;">Card ${idx + 1}: ${escapeHtml(c.front)}</div>
          <div style="color:#424245;margin-top:4px;">${escapeHtml(c.back)}</div>
        </div>`).join('');

      bodyHtml = `<h3 style="font-size:16px;margin:0 0 10px;">Flashcards: ${escapeHtml(interactive.topic || '')}</h3>${cHtml}`;
    } else {
      bodyHtml = formatMarkdown(msg.content);
    }

    return `<div style="margin:0 0 16px;padding:4px 4px 12px;border-bottom:1px solid #e5e5ea;color:#1d1d1f;font-size:13.5px;line-height:1.6;">${bodyHtml}</div>`;
  }).join('');

  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1d1d1f;background:#ffffff;padding:8px;">
      <div style="display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #1d1d1f;padding-bottom:10px;margin-bottom:18px;">
        <div>
          <span style="font-size:22px;font-weight:700;letter-spacing:-0.03em;">Study.</span>
          <span style="font-size:12px;color:#6e6e73;margin-left:8px;">AI Study Partner Notes</span>
        </div>
        <div style="font-size:12px;color:#6e6e73;">${escapeHtml(dateStr)}</div>
      </div>
      <h2 style="font-size:18px;margin-bottom:14px;">${escapeHtml(titleText)}</h2>
      ${blocks}
    </div>`;
}

exportPdfBtn.addEventListener('click', async () => {
  if (!currentChatMessages.length) return;

  const safeSlug = (currentChatTitle || 'study-notes')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'study-notes';

  const htmlString = buildPrintableHtml();

  if (typeof window.html2pdf === 'function') {
    exportPdfBtn.disabled = true;
    exportPdfBtn.textContent = 'Saving PDF...';
    try {
      const container = document.createElement('div');
      container.innerHTML = htmlString;
      await window.html2pdf()
        .set({
          margin: [12, 12, 14, 12],
          filename: `${safeSlug}.pdf`,
          image: { type: 'jpeg', quality: 0.96 },
          html2canvas: { scale: 2, useCORS: true },
          jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
          pagebreak: { mode: ['avoid-all', 'css', 'legacy'] }
        })
        .from(container)
        .save();
    } catch {
      openPrintFallback(htmlString);
    } finally {
      exportPdfBtn.disabled = false;
      exportPdfBtn.textContent = 'Download PDF';
    }
  } else {
    openPrintFallback(htmlString);
  }
});

function openPrintFallback(htmlString) {
  const win = window.open('', '_blank', 'width=850,height=700');
  if (!win) {
    alert('Allow popups to print or save as PDF.');
    return;
  }
  win.document.write(`<!DOCTYPE html><html><head><title>Study Notes</title></head><body style="padding:24px;">${htmlString}</body></html>`);
  win.document.close();
  win.focus();
  win.print();
}

// ============================================================================
// 11. COPY LATEST ANSWER
// ============================================================================
copyBtn.addEventListener('click', async () => {
  if (!lastRawAnswer) return;
  try {
    await navigator.clipboard.writeText(getSpokenText(lastRawAnswer));
    copyBtn.textContent = 'Copied!';
    setTimeout(() => { copyBtn.textContent = 'Copy Last'; }, 1500);
  } catch {
    copyBtn.textContent = 'Failed';
  }
});

// ============================================================================
// 12. SUBMIT MESSAGE & STREAM REPLY LIVE
// ============================================================================
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentUser) {
    applySignedOutState();
    return;
  }

  if (recognition && isListening) recognition.stop();
  stopSpeaking();

  const rawQuestion = input.value.trim();
  const pdfToAttach = pendingPdf;
  const imgToAttach = pendingImage;

  if (!rawQuestion && !imgToAttach) {
    input.focus();
    return;
  }

  const displayQuestion =
    rawQuestion ||
    (currentMode === 'Quiz'
      ? 'Create a practice quiz from this image.'
      : currentMode === 'Flashcards'
        ? 'Create flashcards from this image.'
        : currentMode === 'Summary'
          ? 'Summarize this image.'
          : 'Explain and solve this image.');

  const sendMode = currentMode;
  const isInteractiveMode = sendMode === 'Quiz' || sendMode === 'Flashcards';

  input.value = '';
  askBtn.disabled = true;
  askBtn.textContent = 'Thinking...';

  autoScrollEnabled = true;
  appendMessage('user', displayQuestion, sendMode, imgToAttach?.imageName || '');
  const { bubble: aiBubble, speakBtn } = appendMessage('assistant', '', sendMode);

  const loadingText = imgToAttach
    ? `Analyzing ${imgToAttach.imageName} with Gemini Vision...`
    : sendMode === 'Quiz'
      ? 'Building your interactive quiz...'
      : sendMode === 'Flashcards'
        ? 'Creating flippable flashcards...'
        : `Generating your ${sendMode.toLowerCase()}...`;

  aiBubble.innerHTML = `
    <div class="loading-state">
      <div class="spinner"></div>
      <span>${escapeHtml(loadingText)}</span>
    </div>
  `;

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chatId: currentChatId,
        pdfId: pdfToAttach?.pdfId || null,
        imageId: imgToAttach?.imageId || null,
        question: rawQuestion,
        mode: sendMode
      })
    });

    if (res.status === 401) {
      applySignedOutState();
      return;
    }

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      aiBubble.innerHTML = `<p style="color: var(--danger);">${escapeHtml(data.error || 'Something went wrong.')}</p>`;
      return;
    }

    const returnedChatId = res.headers.get('X-Chat-Id');
    if (returnedChatId) currentChatId = returnedChatId;
    if (!currentChatTitle) currentChatTitle = displayQuestion;

    if (pdfToAttach) {
      attachedPdfName = pdfToAttach.pdfName;
      pendingPdf = null;
      showPdfBanner(attachedPdfName, 'Attached');
    }
    if (imgToAttach) {
      clearPendingImage();
    } else {
      updateInputPlaceholder();
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let fullText = '';
    let renderScheduled = false;

    const scheduleRender = () => {
      if (isInteractiveMode || renderScheduled) return;
      renderScheduled = true;
      requestAnimationFrame(() => {
        aiBubble.innerHTML = formatMarkdown(fullText);
        scrollChatToBottom();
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
    renderAssistantContent(aiBubble, fullText);

    if (speakBtn) {
      speakBtn.hidden = false;
      speakBtn.addEventListener('click', () => toggleSpeak(fullText, speakBtn));
    }

    currentChatMessages.push(
      { role: 'user', mode: sendMode, attachmentName: imgToAttach?.imageName || '', content: displayQuestion },
      { role: 'assistant', mode: sendMode, content: fullText }
    );

    lastRawAnswer = fullText;
    copyBtn.hidden = false;
    exportPdfBtn.hidden = false;
    scrollChatToBottom();

    await loadChatHistory();
  } catch {
    aiBubble.innerHTML = '<p style="color: var(--danger);">Could not reach the server. Make sure npm start is running.</p>';
  } finally {
    askBtn.disabled = false;
    askBtn.textContent = 'Ask';
  }
});

// ============================================================================
// 13. CHAT HISTORY SIDEBAR & DRAWER SYNC
// ============================================================================
async function openChat(chatId) {
  stopSpeaking();
  closeHistoryDrawer();
  clearPendingImage();

  try {
    const res = await fetch(`/api/chats/${chatId}`);
    if (res.status === 401) {
      applySignedOutState();
      return;
    }
    if (!res.ok) return;
    const chat = await res.json();

    currentChatId = chat._id;
    currentChatTitle = chat.title || '';
    currentChatMessages = Array.isArray(chat.messages) ? [...chat.messages] : [];
    pendingPdf = null;
    attachedPdfName = chat.pdfName || '';
    setMode(chat.mode || 'Explain');
    chatBox.innerHTML = '';
    lastRawAnswer = '';

    for (const msg of currentChatMessages) {
      appendMessage(msg.role, msg.content, msg.mode || chat.mode, msg.attachmentName || '');
      if (msg.role === 'assistant') lastRawAnswer = msg.content;
    }

    autoScrollEnabled = true;
    requestAnimationFrame(() => scrollChatToBottom(true));

    setHasChatState(currentChatMessages.length > 0);
    copyBtn.hidden = !lastRawAnswer;
    exportPdfBtn.hidden = currentChatMessages.length === 0;

    if (attachedPdfName) showPdfBanner(attachedPdfName, 'Attached');
    else hidePdfBanner();

    renderChatList(historySearch.value);
  } catch {
    console.error('Could not open chat.');
  }
}

function formatTime(isoDate) {
  if (!isoDate) return '';
  const d = new Date(isoDate);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  return isToday
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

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
  drawerBadge.textContent = allChats.length;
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
      if (currentChatId === chat._id) startNewChat();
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