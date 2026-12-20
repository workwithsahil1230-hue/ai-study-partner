(function () {
  let savedCourses = [];
  let activeCourse = null;
  let activeLessonIndex = 0;
  let activeLessonTab = 'notes';
  let ytPlayer = null;
  let ytApiReady = false;
  let ytPlayerReady = false;
  let iframeLoaded = false;
  let loadedVideoId = null;
  const syncedCourseIds = new Set();

  // DOM Elements
  const viewSwitcher = document.getElementById('viewSwitcher');
  const viewTabs = document.querySelectorAll('.view-tab');
  const appMain = document.getElementById('appMain');
  const coursesMain = document.getElementById('coursesMain');
  const historyDrawerBtn = document.getElementById('historyDrawerBtn');

  const createForm = document.getElementById('courseCreateForm');
  const ytUrlInput = document.getElementById('ytUrlInput');
  const dailyPaceSelect = document.getElementById('dailyPaceSelect');
  const manualNotesInput = document.getElementById('manualNotesInput');
  const buildCourseBtn = document.getElementById('buildCourseBtn');
  const buildStatus = document.getElementById('courseBuildStatus');
  const buildStatusText = document.getElementById('courseBuildStatusText');

  const coursesCountBadge = document.getElementById('coursesCountBadge');
  const savedCoursesList = document.getElementById('savedCoursesList');
  const curriculumWrap = document.getElementById('curriculumWrap');
  const activePacePills = document.querySelectorAll('#activePacePills .pace-pill');
  const courseTimeSummary = document.getElementById('courseTimeSummary');
  const openPlacementBtn = document.getElementById('openPlacementBtn');
  const dayPlanContainer = document.getElementById('dayPlanContainer');

  const courseEmptyView = document.getElementById('courseEmptyView');
  const courseActiveView = document.getElementById('courseActiveView');
  const activeCourseChannel = document.getElementById('activeCourseChannel');
  const activeLessonTitle = document.getElementById('activeLessonTitle');
  const toggleCompleteBtn = document.getElementById('toggleCompleteBtn');
  const lessonTabs = document.querySelectorAll('.lesson-tab');
  const prevLessonBtn = document.getElementById('prevLessonBtn');
  const nextLessonBtn = document.getElementById('nextLessonBtn');
  const lessonNotesPane = document.getElementById('lessonNotesPane');
  const lessonQuizPane = document.getElementById('lessonQuizPane');
  const lessonPinnedPane = document.getElementById('lessonPinnedPane');
  const pinnedCount = document.getElementById('pinnedCount');
  const pinNoteForm = document.getElementById('pinNoteForm');
  const pinNoteInput = document.getElementById('pinNoteInput');
  const pinnedNotesList = document.getElementById('pinnedNotesList');

  const placementModal = document.getElementById('placementModal');
  const closePlacementBtn = document.getElementById('closePlacementBtn');
  const placementQuestionsWrap = document.getElementById('placementQuestionsWrap');
  const submitPlacementBtn = document.getElementById('submitPlacementBtn');

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function fmtDuration(mins) {
    const total = Math.max(0, Math.round(mins));
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h === 0) return `${m}m`;
    return m === 0 ? `${h}h` : `${h}h ${m}m`;
  }

  function renderMd(text) {
    if (typeof window.formatMarkdown === 'function') {
      return window.formatMarkdown(text);
    }
    return `<div class="ai-output"><p>${esc(text).replace(/\n/g, '<br>')}</p></div>`;
  }

  // ============================================================================
  // 1. VIEW SWITCHING (Study Chat <-> YT Courses) & AUTH SYNC
  // ============================================================================
  function switchView(view) {
    const isCourses = view === 'courses';
    viewTabs.forEach((t) => t.classList.toggle('active', t.dataset.view === view));
    appMain.hidden = isCourses;
    coursesMain.hidden = !isCourses;

    if (historyDrawerBtn) {
      historyDrawerBtn.style.display = isCourses ? 'none' : '';
    }

    if (isCourses) {
      loadYouTubeApi();
      loadCourses();
    } else if (ytPlayer && ytPlayerReady && typeof ytPlayer.pauseVideo === 'function') {
      try { ytPlayer.pauseVideo(); } catch {}
    }
  }

  viewTabs.forEach((tab) => tab.addEventListener('click', () => switchView(tab.dataset.view)));

  window.addEventListener('study-auth-changed', (e) => {
    const user = e.detail?.user || null;
    if (user) {
      viewSwitcher.hidden = false;
      loadCourses();
    } else {
      viewSwitcher.hidden = true;
      savedCourses = [];
      activeCourse = null;
      clearVideoPlayer();
      closeFullRoadmapModal();
      switchView('chat');
    }
  });

  const userMenuEl = document.getElementById('userMenu');
  if (userMenuEl && !userMenuEl.hidden) {
    viewSwitcher.hidden = false;
    loadCourses();
  }

  // ============================================================================
  // 2. EMBEDDED YOUTUBE PLAYER + AUTO-SYNC REAL DURATION
  // ============================================================================
  function loadYouTubeApi() {
    if (window.YT && window.YT.Player) {
      ytApiReady = true;
      return;
    }
    if (document.getElementById('yt-iframe-api')) return;
    const tag = document.createElement('script');
    tag.id = 'yt-iframe-api';
    tag.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(tag);
  }

  function buildEmbedUrl(videoId, startSeconds = 0, autoplay = false) {
    const start = Math.max(0, Math.floor(Number(startSeconds) || 0));
    const params = new URLSearchParams({
      start: String(start),
      rel: '0',
      playsinline: '1',
      enablejsapi: '1'
    });
    if (window.location.protocol.startsWith('http')) {
      params.set('origin', window.location.origin);
    }
    if (autoplay) params.set('autoplay', '1');
    return `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
  }

  function clearVideoPlayer() {
    if (ytPlayer && typeof ytPlayer.destroy === 'function') {
      try { ytPlayer.destroy(); } catch {}
    }
    ytPlayer = null;
    ytPlayerReady = false;
    iframeLoaded = false;
    loadedVideoId = null;
    const wrap = document.querySelector('.yt-player-wrap');
    if (wrap) wrap.innerHTML = '<div id="ytPlayerMount"></div>';
  }

  async function syncRealDurationIfNeeded() {
    if (!activeCourse || !ytPlayer || !ytPlayerReady) return;
    if (syncedCourseIds.has(activeCourse._id)) return;
    try {
      const realDur = Math.floor(Number(ytPlayer.getDuration?.() || 0));
      const storedDur = Math.floor(Number(activeCourse.durationSeconds || 0));
      if (realDur >= 60 && Math.abs(realDur - storedDur) > 90) {
        syncedCourseIds.add(activeCourse._id);
        const res = await fetch(`/api/courses/${activeCourse._id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ syncDurationSeconds: realDur })
        });
        if (res.ok) {
          activeCourse = await res.json();
          renderDayPlan();
          loadCourses();
        }
      }
    } catch {}
  }

  function attachYouTubeApiToIframe() {
    if (!ytApiReady || !iframeLoaded || !window.YT?.Player || ytPlayer) return;
    const iframe = document.getElementById('ytPlayerIframe');
    if (!iframe) return;

    try {
      ytPlayer = new window.YT.Player(iframe, {
        events: {
          onReady: () => {
            ytPlayerReady = true;
            syncRealDurationIfNeeded();
          },
          onError: () => {
            ytPlayerReady = false;
          }
        }
      });
    } catch {
      ytPlayer = null;
      ytPlayerReady = false;
    }
  }

  function createDirectIframe(videoId, startSeconds = 0, autoplay = false) {
    const wrap = document.querySelector('.yt-player-wrap');
    if (!wrap) return;

    if (ytPlayer && typeof ytPlayer.destroy === 'function') {
      try { ytPlayer.destroy(); } catch {}
    }
    ytPlayer = null;
    ytPlayerReady = false;
    iframeLoaded = false;
    loadedVideoId = videoId;

    wrap.innerHTML = '';
    const iframe = document.createElement('iframe');
    iframe.id = 'ytPlayerIframe';
    iframe.src = buildEmbedUrl(videoId, startSeconds, autoplay);
    iframe.title = activeCourse?.title || 'YouTube Lesson Player';
    iframe.width = '100%';
    iframe.height = '100%';
    iframe.frameBorder = '0';
    iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.allowFullscreen = true;

    iframe.addEventListener('load', () => {
      iframeLoaded = true;
      loadYouTubeApi();
      attachYouTubeApiToIframe();
    });

    wrap.appendChild(iframe);
  }

  window.onYouTubeIframeAPIReady = () => {
    ytApiReady = true;
    attachYouTubeApiToIframe();
  };

  function mountOrLoadVideo(videoId, startSeconds = 0, autoplay = false) {
    const sec = Math.max(0, Math.floor(Number(startSeconds) || 0));

    if (loadedVideoId === videoId && ytPlayer && ytPlayerReady && typeof ytPlayer.seekTo === 'function') {
      try {
        ytPlayer.seekTo(sec, true);
        if (autoplay) ytPlayer.playVideo();
        return;
      } catch {}
    }

    createDirectIframe(videoId, sec, autoplay);
  }

  function seekToTimestamp(seconds) {
    const sec = Math.max(0, Math.floor(Number(seconds) || 0));
    if (ytPlayer && ytPlayerReady && typeof ytPlayer.seekTo === 'function') {
      try {
        ytPlayer.seekTo(sec, true);
        ytPlayer.playVideo();
      } catch {
        if (activeCourse) createDirectIframe(activeCourse.videoId, sec, true);
      }
    } else if (activeCourse) {
      createDirectIframe(activeCourse.videoId, sec, true);
    }
    document.querySelector('.yt-player-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function getCurrentPlaybackTime() {
    if (ytPlayer && ytPlayerReady && typeof ytPlayer.getCurrentTime === 'function') {
      try {
        const t = Math.floor(ytPlayer.getCurrentTime());
        if (!Number.isNaN(t) && t >= 0) return t;
      } catch {}
    }
    return activeCourse?.lessons?.[activeLessonIndex]?.startTime || 0;
  }

  // ============================================================================
  // 3. LOAD, CREATE & DELETE COURSES
  // ============================================================================
  async function loadCourses() {
    try {
      const res = await fetch('/api/courses');
      if (!res.ok) return;
      const data = await res.json();
      savedCourses = Array.isArray(data) ? data : [];
      renderSavedCoursesList();
    } catch {}
  }

  function renderSavedCoursesList() {
    coursesCountBadge.textContent = savedCourses.length;
    savedCoursesList.innerHTML = '';

    if (!savedCourses.length) {
      savedCoursesList.innerHTML = '<li class="history-empty">Paste a YouTube link above to build your first course.</li>';
      return;
    }

    savedCourses.forEach((c) => {
      const li = document.createElement('li');
      li.className = 'history-item';
      if (activeCourse && activeCourse._id === c._id) li.classList.add('active-chat');

      const pct = c.totalLessons ? Math.round((c.completedCount / c.totalLessons) * 100) : 0;

      const content = document.createElement('div');
      content.className = 'history-content';
      content.innerHTML = `
        <div class="history-top-meta">
          <span class="history-mode">${esc(c.channel)}</span>
          <span class="history-time">${pct}% done</span>
        </div>
        <div class="history-question">${esc(c.title)}</div>
        <div class="history-pdf-tag">${c.totalLessons} lessons • ${c.dailyMinutes}m/day</div>
      `;
      content.addEventListener('click', () => openCourse(c._id));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'delete-btn';
      delBtn.title = 'Delete course';
      delBtn.textContent = '×';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await fetch(`/api/courses/${c._id}`, { method: 'DELETE' });
        if (activeCourse?._id === c._id) {
          activeCourse = null;
          clearVideoPlayer();
          curriculumWrap.hidden = true;
          courseActiveView.hidden = true;
          courseEmptyView.hidden = false;
        }
        await loadCourses();
      });

      li.appendChild(content);
      li.appendChild(delBtn);
      savedCoursesList.appendChild(li);
    });
  }

  createForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = ytUrlInput.value.trim();
    if (!url) return;

    buildCourseBtn.disabled = true;
    buildCourseBtn.textContent = 'Building...';
    buildStatus.hidden = false;
    buildStatusText.textContent = 'Extracting video info & generating your multi-day roadmap...';

    try {
      const res = await fetch('/api/courses/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          dailyMinutes: Number(dailyPaceSelect.value),
          manualNotes: manualNotesInput.value.trim()
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || 'Could not generate course.');
        return;
      }

      ytUrlInput.value = '';
      manualNotesInput.value = '';
      activeCourse = data;
      activeLessonIndex = 0;
      await loadCourses();
      renderActiveCourse(true, false);
    } catch {
      alert('Could not reach the server. Make sure npm start is running.');
    } finally {
      buildCourseBtn.disabled = false;
      buildCourseBtn.textContent = 'Build Course';
      buildStatus.hidden = true;
    }
  });

  async function openCourse(courseId) {
    try {
      const res = await fetch(`/api/courses/${courseId}`);
      if (!res.ok) return;
      activeCourse = await res.json();
      const firstTodo = activeCourse.lessons.findIndex((l) => l.status === 'todo');
      activeLessonIndex = firstTodo >= 0 ? firstTodo : 0;
      renderSavedCoursesList();
      renderActiveCourse(true, false);
    } catch {}
  }

  // ============================================================================
  // 4. ROADMAP BUILDER (All Days Plan + Connected Timeline + Full Roadmap View)
  // ============================================================================
  function buildRoadmapData(course) {
    const pace = course.dailyMinutes || 60;
    const lessons = course.lessons || [];
    const totalMins = lessons.reduce((acc, l) => acc + (l.durationMinutes || 5), 0);

    const remainingLessons = lessons
      .map((l, index) => ({ ...l, index }))
      .filter((l) => l.status !== 'known');

    const knownLessons = lessons
      .map((l, index) => ({ ...l, index }))
      .filter((l) => l.status === 'known');

    const remainingMins = remainingLessons.reduce((acc, l) => acc + (l.durationMinutes || 5), 0);
    const completedCount = lessons.filter((l) => l.status === 'completed' || l.status === 'known').length;
    const progressPct = lessons.length ? Math.round((completedCount / lessons.length) * 100) : 0;

    // Group active lessons cleanly across Day 1, Day 2, Day 3...
    const days = [];
    let currentDay = { dayNum: 1, mins: 0, items: [] };

    remainingLessons.forEach((lesson) => {
      const dur = Math.max(1, lesson.durationMinutes || 5);
      if (currentDay.items.length > 0 && currentDay.mins + dur > pace) {
        days.push(currentDay);
        currentDay = { dayNum: days.length + 1, mins: 0, items: [] };
      }
      currentDay.items.push(lesson);
      currentDay.mins += dur;
    });
    if (currentDay.items.length > 0) days.push(currentDay);

    days.forEach((d) => {
      d.allDone = d.items.length > 0 && d.items.every((l) => l.status === 'completed');
      d.isActiveDay = d.items.some((l) => l.index === activeLessonIndex);
    });

    return {
      pace,
      lessons,
      days,
      knownLessons,
      totalMins,
      remainingMins,
      completedCount,
      progressPct
    };
  }

  function renderDayPlan() {
    if (!activeCourse) return;
    curriculumWrap.hidden = false;

    const rm = buildRoadmapData(activeCourse);
    activePacePills.forEach((p) => p.classList.toggle('active', Number(p.dataset.pace) === rm.pace));

    const timeComparison =
      rm.knownLessons.length > 0
        ? `<span class="strike-time">${fmtDuration(rm.totalMins)}</span> <strong>${fmtDuration(rm.remainingMins)}</strong> • ${rm.days.length} ${rm.days.length === 1 ? 'Day' : 'Days'} Roadmap`
        : `<strong>${fmtDuration(rm.totalMins)}</strong> • ${rm.days.length} ${rm.days.length === 1 ? 'Day' : 'Days'} Roadmap`;

    courseTimeSummary.innerHTML = `
      <div class="roadmap-summary-row">
        <div>${timeComparison}</div>
        <button type="button" id="expandRoadmapBtn" class="roadmap-expand-btn">Full Map ↗</button>
      </div>
      <div class="roadmap-progress-wrap">
        <div class="roadmap-progress-meta">
          <span>Course Progress</span>
          <strong>${rm.progressPct}% (${rm.completedCount}/${rm.lessons.length})</strong>
        </div>
        <div class="roadmap-bar">
          <div class="roadmap-bar-fill" style="width:${rm.progressPct}%;"></div>
        </div>
      </div>
    `;

    document.getElementById('expandRoadmapBtn')?.addEventListener('click', openFullRoadmapModal);

    openPlacementBtn.hidden = !(activeCourse.placementTest && activeCourse.placementTest.length > 0);
    openPlacementBtn.textContent = activeCourse.placementDone
      ? 'Retake Placement Test'
      : 'Take 2-Min Placement Test';

    dayPlanContainer.innerHTML = '';

    // Connected Vertical Roadmap Timeline
    const timeline = document.createElement('div');
    timeline.className = 'roadmap-timeline';

    rm.days.forEach((day) => {
      const dayBlock = document.createElement('div');
      dayBlock.className = `roadmap-day ${day.allDone ? 'done' : ''} ${day.isActiveDay ? 'current-day' : ''}`;

      const dayHead = document.createElement('div');
      dayHead.className = 'roadmap-day-head';
      dayHead.innerHTML = `
        <span class="roadmap-day-badge">${day.allDone ? '✓' : `D${day.dayNum}`}</span>
        <div class="roadmap-day-title-wrap">
          <span class="roadmap-day-name">Day ${day.dayNum}</span>
          <span class="roadmap-day-sub">${day.items.length} ${day.items.length === 1 ? 'lesson' : 'lessons'} • ${fmtDuration(day.mins)}</span>
        </div>
      `;
      dayBlock.appendChild(dayHead);

      const stepsWrap = document.createElement('div');
      stepsWrap.className = 'roadmap-steps';

      day.items.forEach((lesson) => {
        const isCurrent = lesson.index === activeLessonIndex;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `roadmap-step-btn ${isCurrent ? 'active' : ''} ${lesson.status}`;
        btn.innerHTML = `
          <span class="roadmap-node">${lesson.status === 'completed' ? '✓' : lesson.index + 1}</span>
          <span class="roadmap-step-body">
            <span class="roadmap-step-title">${esc(lesson.title)}</span>
            <span class="roadmap-step-meta">${fmtTime(lesson.startTime)} – ${fmtTime(lesson.endTime)} • ${lesson.durationMinutes}m</span>
          </span>
        `;
        btn.addEventListener('click', () => {
          activeLessonIndex = lesson.index;
          renderActiveCourse(true, true);
        });
        stepsWrap.appendChild(btn);
      });

      dayBlock.appendChild(stepsWrap);
      timeline.appendChild(dayBlock);
    });

    // Finish Goal Node at the bottom of the roadmap
    const goalDone = rm.lessons.length > 0 && rm.completedCount === rm.lessons.length;
    const goalBlock = document.createElement('div');
    goalBlock.className = `roadmap-goal ${goalDone ? 'done' : ''}`;
    goalBlock.innerHTML = `
      <span class="roadmap-goal-badge">${goalDone ? '✓' : '★'}</span>
      <div class="roadmap-day-title-wrap">
        <span class="roadmap-day-name">${goalDone ? 'Course Mastered!' : 'Goal: Finish Course'}</span>
        <span class="roadmap-day-sub">${rm.days.length} ${rm.days.length === 1 ? 'day' : 'days'} total at ${rm.pace}m/day</span>
      </div>
    `;
    timeline.appendChild(goalBlock);
    dayPlanContainer.appendChild(timeline);

    // Skipped / Known Lessons Section
    if (rm.knownLessons.length > 0) {
      const skippedWrap = document.createElement('div');
      skippedWrap.className = 'roadmap-skipped-box';
      skippedWrap.innerHTML = `<div class="day-label">Known (Skipped) <span>${rm.knownLessons.length}</span></div>`;

      rm.knownLessons.forEach((lesson) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `lesson-row-btn known ${lesson.index === activeLessonIndex ? 'active' : ''}`;
        btn.innerHTML = `
          <span class="lesson-dot">★</span>
          <span class="lesson-row-info">
            <span class="lesson-row-title">${esc(lesson.title)}</span>
            <span class="lesson-row-meta">${fmtTime(lesson.startTime)} • Skipped by placement</span>
          </span>
        `;
        btn.addEventListener('click', () => {
          activeLessonIndex = lesson.index;
          renderActiveCourse(true, true);
        });
        skippedWrap.appendChild(btn);
      });

      dayPlanContainer.appendChild(skippedWrap);
    }
  }

  // Full-Screen Visual Roadmap Overlay (Shows All Days Side-by-Side on PC)
  function closeFullRoadmapModal() {
    document.getElementById('fullRoadmapModal')?.remove();
  }

  function openFullRoadmapModal() {
    if (!activeCourse) return;
    closeFullRoadmapModal();

    const rm = buildRoadmapData(activeCourse);
    const overlay = document.createElement('div');
    overlay.id = 'fullRoadmapModal';
    overlay.className = 'auth-overlay';

    const card = document.createElement('div');
    card.className = 'auth-card roadmap-modal-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');

    card.innerHTML = `
      <div class="placement-modal-head">
        <div>
          <span class="history-mode">${rm.days.length}-Day Learning Roadmap • ${rm.pace}m/day</span>
          <h2>${esc(activeCourse.title)}</h2>
        </div>
        <button type="button" class="pdf-remove-btn" id="closeFullRoadmapBtn" aria-label="Close">×</button>
      </div>
      <div class="roadmap-progress-wrap" style="margin-bottom:16px;">
        <div class="roadmap-progress-meta">
          <span>Overall Completion</span>
          <strong>${rm.progressPct}% (${rm.completedCount} of ${rm.lessons.length} lessons)</strong>
        </div>
        <div class="roadmap-bar">
          <div class="roadmap-bar-fill" style="width:${rm.progressPct}%;"></div>
        </div>
      </div>
      <div class="roadmap-board-grid" id="roadmapBoardGrid"></div>
    `;

    const grid = card.querySelector('#roadmapBoardGrid');

    rm.days.forEach((day) => {
      const col = document.createElement('div');
      col.className = `roadmap-board-day ${day.allDone ? 'done' : ''} ${day.isActiveDay ? 'current-day' : ''}`;
      col.innerHTML = `
        <div class="roadmap-board-head">
          <span class="roadmap-day-badge">${day.allDone ? '✓' : `D${day.dayNum}`}</span>
          <div>
            <div class="roadmap-day-name">Day ${day.dayNum}</div>
            <div class="roadmap-day-sub">${fmtDuration(day.mins)} total</div>
          </div>
        </div>
      `;

      const list = document.createElement('div');
      list.className = 'roadmap-board-lessons';

      day.items.forEach((lesson) => {
        const itemBtn = document.createElement('button');
        itemBtn.type = 'button';
        itemBtn.className = `roadmap-step-btn ${lesson.index === activeLessonIndex ? 'active' : ''} ${lesson.status}`;
        itemBtn.innerHTML = `
          <span class="roadmap-node">${lesson.status === 'completed' ? '✓' : lesson.index + 1}</span>
          <span class="roadmap-step-body">
            <span class="roadmap-step-title">${esc(lesson.title)}</span>
            <span class="roadmap-step-meta">${fmtTime(lesson.startTime)} – ${fmtTime(lesson.endTime)} • ${lesson.durationMinutes}m</span>
          </span>
        `;
        itemBtn.addEventListener('click', () => {
          activeLessonIndex = lesson.index;
          closeFullRoadmapModal();
          renderActiveCourse(true, true);
        });
        list.appendChild(itemBtn);
      });

      col.appendChild(list);
      grid.appendChild(col);
    });

    overlay.appendChild(card);
    document.body.appendChild(overlay);

    card.querySelector('#closeFullRoadmapBtn').addEventListener('click', closeFullRoadmapModal);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeFullRoadmapModal();
    });
  }

  activePacePills.forEach((pill) => {
    pill.addEventListener('click', async () => {
      if (!activeCourse) return;
      const newPace = Number(pill.dataset.pace);
      const res = await fetch(`/api/courses/${activeCourse._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyMinutes: newPace })
      });
      if (res.ok) {
        activeCourse = await res.json();
        renderDayPlan();
        loadCourses();
      }
    });
  });

  // ============================================================================
  // 5. ACTIVE LESSON VIEW (Notes, Timestamp-Linked Quiz, Pinned Notes)
  // ============================================================================
  function renderActiveCourse(shouldLoadVideo = false, autoplay = false) {
    if (!activeCourse || !activeCourse.lessons?.length) return;

    courseEmptyView.hidden = true;
    courseActiveView.hidden = false;

    const lesson = activeCourse.lessons[activeLessonIndex];
    const startSec = Math.max(0, Math.floor(Number(lesson.startTime) || 0));

    activeCourseChannel.textContent = `${activeCourse.title} • Lesson ${activeLessonIndex + 1} of ${activeCourse.lessons.length}`;
    activeLessonTitle.textContent = lesson.title;

    toggleCompleteBtn.textContent =
      lesson.status === 'completed' ? '✓ Completed' : 'Mark Complete';
    toggleCompleteBtn.classList.toggle('completed-btn', lesson.status === 'completed');

    prevLessonBtn.disabled = activeLessonIndex === 0;
    nextLessonBtn.disabled = activeLessonIndex === activeCourse.lessons.length - 1;

    if (shouldLoadVideo) {
      mountOrLoadVideo(activeCourse.videoId, startSec, autoplay);
    }

    lessonNotesPane.innerHTML = renderMd(lesson.notes || 'No notes for this lesson.');
    renderLessonQuiz(lesson);
    renderPinnedNotes();

    renderDayPlan();
    switchLessonTab(activeLessonTab);
  }

  function renderLessonQuiz(lesson) {
    lessonQuizPane.innerHTML = '';
    const questions = lesson.quiz || [];
    if (!questions.length) {
      lessonQuizPane.innerHTML = '<p class="history-empty">No quiz questions for this lesson.</p>';
      return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'quiz-widget';

    questions.forEach((q, qIdx) => {
      const card = document.createElement('div');
      card.className = 'quiz-q-card';

      const qText = document.createElement('div');
      qText.className = 'quiz-q-text';
      qText.textContent = `${qIdx + 1}. ${q.question}`;

      const optionsWrap = document.createElement('div');
      optionsWrap.className = 'quiz-options';

      const feedback = document.createElement('div');
      feedback.className = 'quiz-explanation';
      feedback.hidden = true;

      const btns = [];
      (q.options || []).forEach((opt, optIdx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quiz-option';
        btn.innerHTML = `<span class="quiz-letter">${String.fromCharCode(65 + optIdx)}</span><span>${esc(opt)}</span>`;

        btn.addEventListener('click', () => {
          btns.forEach((b) => { b.disabled = true; });
          const correct = Number(q.correctIndex);
          const tsLabel = fmtTime(q.timestamp ?? lesson.startTime);

          if (optIdx === correct) {
            btn.classList.add('correct');
            feedback.innerHTML = `<strong>Correct!</strong> ${esc(q.explanation || '')}`;
          } else {
            btn.classList.add('wrong');
            if (btns[correct]) btns[correct].classList.add('correct');
            feedback.innerHTML = `
              <div>${esc(q.explanation || 'Review this concept in the video.')}</div>
              <button type="button" class="replay-moment-btn">▶ Replay ${tsLabel} that explains it</button>
            `;
            feedback.querySelector('.replay-moment-btn').addEventListener('click', () => {
              seekToTimestamp(q.timestamp ?? lesson.startTime);
            });
          }
          feedback.hidden = false;
        });

        btns.push(btn);
        optionsWrap.appendChild(btn);
      });

      card.appendChild(qText);
      card.appendChild(optionsWrap);
      card.appendChild(feedback);
      wrap.appendChild(card);
    });

    lessonQuizPane.appendChild(wrap);
  }

  function renderPinnedNotes() {
    const notes = activeCourse?.pinnedNotes || [];
    pinnedCount.textContent = notes.length;
    pinnedNotesList.innerHTML = '';

    if (!notes.length) {
      pinnedNotesList.innerHTML = '<li class="history-empty">No pinned notes yet. Pause or watch the video and pin a moment above.</li>';
      return;
    }

    notes.forEach((n) => {
      const li = document.createElement('li');
      li.className = 'pinned-note-item';

      const tsBtn = document.createElement('button');
      tsBtn.type = 'button';
      tsBtn.className = 'timestamp-chip';
      tsBtn.textContent = `▶ ${fmtTime(n.timestamp)}`;
      tsBtn.addEventListener('click', () => seekToTimestamp(n.timestamp));

      const txt = document.createElement('span');
      txt.className = 'pinned-note-text';
      txt.textContent = n.text;

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'delete-btn';
      del.textContent = '×';
      del.addEventListener('click', async () => {
        const res = await fetch(`/api/courses/${activeCourse._id}/notes/${n._id}`, { method: 'DELETE' });
        if (res.ok) {
          const data = await res.json();
          activeCourse.pinnedNotes = data.pinnedNotes;
          renderPinnedNotes();
        }
      });

      li.appendChild(tsBtn);
      li.appendChild(txt);
      li.appendChild(del);
      pinnedNotesList.appendChild(li);
    });
  }

  pinNoteForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeCourse) return;
    const text = pinNoteInput.value.trim();
    if (!text) return;

    const timestamp = getCurrentPlaybackTime();
    pinNoteInput.value = '';

    const res = await fetch(`/api/courses/${activeCourse._id}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timestamp, text, lessonIndex: activeLessonIndex })
    });

    if (res.ok) {
      const data = await res.json();
      activeCourse.pinnedNotes = data.pinnedNotes;
      renderPinnedNotes();
    }
  });

  function switchLessonTab(tabName) {
    activeLessonTab = tabName;
    lessonTabs.forEach((b) => b.classList.toggle('active', b.dataset.ltab === tabName));
    lessonNotesPane.hidden = tabName !== 'notes';
    lessonQuizPane.hidden = tabName !== 'quiz';
    lessonPinnedPane.hidden = tabName !== 'pinned';
  }

  lessonTabs.forEach((b) => b.addEventListener('click', () => switchLessonTab(b.dataset.ltab)));

  toggleCompleteBtn.addEventListener('click', async () => {
    if (!activeCourse) return;
    const currentStatus = activeCourse.lessons[activeLessonIndex].status;
    const nextStatus = currentStatus === 'completed' ? 'todo' : 'completed';

    const res = await fetch(`/api/courses/${activeCourse._id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lessonUpdate: { index: activeLessonIndex, status: nextStatus } })
    });
    if (res.ok) {
      activeCourse = await res.json();
      renderActiveCourse(false, false);
      loadCourses();
    }
  });

  prevLessonBtn.addEventListener('click', () => {
    if (activeLessonIndex > 0) {
      activeLessonIndex--;
      renderActiveCourse(true, true);
    }
  });

  nextLessonBtn.addEventListener('click', () => {
    if (activeCourse && activeLessonIndex < activeCourse.lessons.length - 1) {
      activeLessonIndex++;
      renderActiveCourse(true, true);
    }
  });

  // ============================================================================
  // 6. 2-MINUTE PLACEMENT TEST MODAL (Auto-Skips Known Lessons)
  // ============================================================================
  openPlacementBtn.addEventListener('click', () => {
    if (!activeCourse?.placementTest?.length) return;
    placementQuestionsWrap.innerHTML = '';

    activeCourse.placementTest.forEach((q, idx) => {
      const card = document.createElement('div');
      card.className = 'quiz-q-card';
      const lessonName = activeCourse.lessons[q.lessonIndex]?.title || `Lesson ${q.lessonIndex + 1}`;

      const optsHtml = (q.options || [])
        .map(
          (opt, oIdx) => `
          <label class="placement-opt-label">
            <input type="radio" name="pt_q_${idx}" value="${oIdx}" />
            <span>${esc(opt)}</span>
          </label>`
        )
        .join('');

      card.innerHTML = `
        <div class="history-mode" style="margin-bottom:4px;">Tests: ${esc(lessonName)}</div>
        <div class="quiz-q-text">${idx + 1}. ${esc(q.question)}</div>
        <div class="quiz-options">${optsHtml}</div>
      `;
      placementQuestionsWrap.appendChild(card);
    });

    placementModal.hidden = false;
  });

  closePlacementBtn.addEventListener('click', () => {
    placementModal.hidden = true;
  });

  submitPlacementBtn.addEventListener('click', async () => {
    if (!activeCourse) return;
    const knownIndices = [];

    activeCourse.placementTest.forEach((q, idx) => {
      const chosen = placementQuestionsWrap.querySelector(`input[name="pt_q_${idx}"]:checked`);
      if (chosen && Number(chosen.value) === Number(q.correctIndex)) {
        knownIndices.push(q.lessonIndex);
      }
    });

    submitPlacementBtn.disabled = true;
    submitPlacementBtn.textContent = 'Updating plan...';

    try {
      const res = await fetch(`/api/courses/${activeCourse._id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ placementKnownIndices: knownIndices })
      });
      if (res.ok) {
        activeCourse = await res.json();
        const firstTodo = activeCourse.lessons.findIndex((l) => l.status === 'todo');
        if (firstTodo >= 0) activeLessonIndex = firstTodo;
        placementModal.hidden = true;
        renderActiveCourse(true, false);
        loadCourses();
      }
    } finally {
      submitPlacementBtn.disabled = false;
      submitPlacementBtn.textContent = 'Apply to My Study Plan';
    }
  });
})();