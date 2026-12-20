import express from 'express';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import Course from '../models/Course.js';
import { fetchYouTubeVideoInfo, formatSeconds } from '../utils/youtube.js';

function buildCoursePrompt(info, manualNotes = '') {
  const totalMins = Math.max(5, Math.round(info.durationSeconds / 60));
  let targetLessons = 4;
  if (totalMins > 200) targetLessons = 8;
  else if (totalMins > 120) targetLessons = 7;
  else if (totalMins > 60) targetLessons = 6;
  else if (totalMins > 25) targetLessons = 5;

  let sourceMaterial = '';
  if (info.chapters.length > 0) {
    const chList = info.chapters.map((c) => `${c.label} - ${c.title}`).join('\n');
    sourceMaterial += `Video Chapters:\n${chList}\n\n`;
  }
  if (info.transcript) {
    sourceMaterial += `Timestamped Video Transcript:\n${info.transcript.slice(0, 9000)}\n\n`;
  }
  if (manualNotes) {
    sourceMaterial += `Additional Transcript / Outline provided by learner:\n${manualNotes.slice(0, 6000)}\n\n`;
  }

  return `You are an expert curriculum designer.
Turn this YouTube video into a structured, self-paced mini-course covering the ENTIRE video from 0 to ${info.durationSeconds} seconds.

Video Title: ${info.title}
Channel: ${info.channel}
Total Duration: ${formatSeconds(info.durationSeconds)} (${info.durationSeconds} seconds)

${sourceMaterial || 'No transcript was available; design a thorough lesson breakdown for this exact topic and divide timestamps evenly from 0 to ' + info.durationSeconds + ' seconds.'}

Rules:
- Create exactly ${targetLessons} sequential lessons covering the ENTIRE video from startTime 0 to final endTime ${info.durationSeconds}.
- Make sure lesson timestamps cover the whole video proportionally (do not stop early).
- Keep each lesson's "notes" concise (3-4 short bullet points + 1 bold takeaway). Use single quotes instead of double quotes inside prose.
- Include 2 short multiple-choice quiz questions per lesson with a numeric "timestamp" (in seconds, between that lesson's startTime and endTime).
- Include a "placementTest" array with 1 short diagnostic question per lesson (up to 6 questions).
- Output ONLY a single strictly valid JSON object matching this schema:

{
  "courseTitle": "Clean Course Title",
  "placementTest": [
    {
      "question": "Short diagnostic question?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "lessonIndex": 0
    }
  ],
  "lessons": [
    {
      "title": "Lesson Title",
      "startTime": 0,
      "endTime": 1800,
      "durationMinutes": 30,
      "notes": "### Core Concept\\n- Point 1\\n- Point 2\\n\\n**Takeaway:** One-line summary.",
      "quiz": [
        {
          "question": "Lesson quiz question?",
          "options": ["Option A", "Option B", "Option C", "Option D"],
          "correctIndex": 1,
          "explanation": "Brief reason why this is correct.",
          "timestamp": 420
        }
      ]
    }
  ]
}`;
}

function parseJsonObject(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new Error('AI returned an incomplete response.');
  }

  const candidate = cleaned.slice(start, end + 1);

  try {
    return JSON.parse(candidate);
  } catch {
    const repaired = candidate
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
    return JSON.parse(repaired);
  }
}

function rescaleLessonsToDuration(lessons, targetDurationSec) {
  const maxSec = Math.max(60, Math.floor(Number(targetDurationSec) || 1800));
  const count = lessons.length;
  if (count === 0) return lessons;

  const lastEnd = Number(lessons[count - 1]?.endTime) || 0;
  const shouldEvenlyDistribute = lastEnd <= 0 || lastEnd < maxSec * 0.25;
  const ratio = shouldEvenlyDistribute ? 1 : maxSec / lastEnd;
  const chunk = Math.floor(maxSec / count);

  return lessons.map((lesson, idx) => {
    const startTime = shouldEvenlyDistribute
      ? idx * chunk
      : Math.max(0, Math.min(maxSec - 10, Math.round((Number(lesson.startTime) || 0) * ratio)));

    const endTime =
      idx === count - 1
        ? maxSec
        : shouldEvenlyDistribute
          ? (idx + 1) * chunk
          : Math.max(startTime + 30, Math.min(maxSec, Math.round((Number(lesson.endTime) || (idx + 1) * chunk) * ratio)));

    const durationMinutes = Math.max(1, Math.round((endTime - startTime) / 60));

    const quiz = (lesson.quiz || []).map((q) => {
      const oldTs = Number(q.timestamp) || startTime;
      const scaledTs = shouldEvenlyDistribute
        ? startTime + Math.floor((endTime - startTime) * 0.35)
        : Math.round(oldTs * ratio);
      const clampedTs = Math.max(startTime, Math.min(endTime, scaledTs));
      return {
        question: q.question,
        options: q.options,
        correctIndex: q.correctIndex,
        explanation: q.explanation,
        timestamp: clampedTs
      };
    });

    return {
      title: lesson.title,
      startTime,
      endTime,
      durationMinutes,
      status: lesson.status || 'todo',
      notes: lesson.notes,
      quiz
    };
  });
}

function sanitizeCourseData(aiData, info, dailyMinutes) {
  const maxSec = Math.max(60, info.durationSeconds || 1800);
  const rawLessons = Array.isArray(aiData.lessons) && aiData.lessons.length > 0 ? aiData.lessons : [];

  if (rawLessons.length === 0) {
    throw new Error('Could not build lessons for this video. Please try again.');
  }

  const chunk = Math.floor(maxSec / rawLessons.length);

  let lessons = rawLessons.map((lesson, idx) => {
    const startTime = Math.max(0, Math.min(maxSec - 10, Math.floor(Number(lesson.startTime) || idx * chunk)));
    const fallbackEnd = idx === rawLessons.length - 1 ? maxSec : Math.min(maxSec, (idx + 1) * chunk);
    const rawEnd = Math.floor(Number(lesson.endTime) || fallbackEnd);
    const endTime = rawEnd > startTime ? Math.min(maxSec, rawEnd) : fallbackEnd;
    const durationMinutes = Math.max(1, Math.round((endTime - startTime) / 60));

    const quiz = Array.isArray(lesson.quiz)
      ? lesson.quiz
          .filter((q) => q && q.question && Array.isArray(q.options) && q.options.length >= 2)
          .map((q) => ({
            question: String(q.question),
            options: q.options.slice(0, 4).map(String),
            correctIndex: Math.max(0, Math.min(q.options.length - 1, Number(q.correctIndex) || 0)),
            explanation: String(q.explanation || ''),
            timestamp: Math.max(startTime, Math.min(endTime, Math.floor(Number(q.timestamp) || startTime)))
          }))
      : [];

    return {
      title: String(lesson.title || `Lesson ${idx + 1}`),
      startTime,
      endTime,
      durationMinutes,
      status: 'todo',
      notes: String(lesson.notes || 'Study notes for this lesson.'),
      quiz
    };
  });

  // Ensure lessons cover the true full duration of the video
  const finalEnd = lessons[lessons.length - 1]?.endTime || 0;
  if (finalEnd < maxSec * 0.75) {
    lessons = rescaleLessonsToDuration(lessons, maxSec);
  }

  const placementTest = Array.isArray(aiData.placementTest)
    ? aiData.placementTest
        .filter((q) => q && q.question && Array.isArray(q.options) && q.options.length >= 2)
        .map((q, idx) => ({
          question: String(q.question),
          options: q.options.slice(0, 4).map(String),
          correctIndex: Math.max(0, Math.min(q.options.length - 1, Number(q.correctIndex) || 0)),
          lessonIndex: Math.max(0, Math.min(lessons.length - 1, Number(q.lessonIndex ?? idx) || 0))
        }))
    : [];

  return {
    videoId: info.videoId,
    videoUrl: info.videoUrl,
    title: String(aiData.courseTitle || info.title),
    channel: info.channel,
    durationSeconds: maxSec,
    dailyMinutes: [30, 60, 90, 120].includes(Number(dailyMinutes)) ? Number(dailyMinutes) : 60,
    placementDone: false,
    placementTest,
    lessons,
    pinnedNotes: []
  };
}

export default function createCoursesRouter({ requireAuth, isMongoConnectedFn, generateAIText, DATA_DIR }) {
  const router = express.Router();
  const LOCAL_COURSES_FILE = path.join(DATA_DIR, 'courses.json');

  function loadLocalCourses() {
    try {
      if (!fs.existsSync(LOCAL_COURSES_FILE)) return [];
      const parsed = JSON.parse(fs.readFileSync(LOCAL_COURSES_FILE, 'utf-8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveLocalCourses(courses) {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(LOCAL_COURSES_FILE, JSON.stringify(courses, null, 2), 'utf-8');
    } catch (err) {
      console.error('Could not save local courses:', err.message);
    }
  }

  let localCourses = loadLocalCourses();

  function toSummary(c) {
    const lessons = c.lessons || [];
    const total = lessons.length;
    const done = lessons.filter((l) => l.status === 'completed' || l.status === 'known').length;
    const known = lessons.filter((l) => l.status === 'known').length;
    return {
      _id: c._id,
      videoId: c.videoId,
      title: c.title,
      channel: c.channel,
      durationSeconds: c.durationSeconds,
      dailyMinutes: c.dailyMinutes,
      totalLessons: total,
      completedCount: done,
      knownCount: known,
      updatedAt: c.updatedAt
    };
  }

  router.get('/', requireAuth, async (req, res) => {
    try {
      const userId = req.user.id;
      if (isMongoConnectedFn()) {
        const courses = await Course.find({ userId }).sort({ updatedAt: -1 }).limit(30);
        return res.json(courses.map(toSummary));
      }
      res.json(localCourses.filter((c) => c.userId === userId).map(toSummary));
    } catch (err) {
      console.error('List Courses Error:', err);
      res.status(500).json({ error: 'Could not load courses.' });
    }
  });

  router.post('/generate', requireAuth, async (req, res) => {
    try {
      const { url, dailyMinutes = 60, manualNotes = '' } = req.body;
      if (!url || !String(url).trim()) {
        return res.status(400).json({ error: 'Please paste a YouTube video link.' });
      }

      const info = await fetchYouTubeVideoInfo(url);
      const prompt = buildCoursePrompt(info, String(manualNotes || '').trim());

      let parsed = null;
      let preferProvider = 'groq';

      for (let attempt = 1; attempt <= 2; attempt++) {
        const { text, provider, modelName } = await generateAIText(prompt, {
          jsonMode: true,
          preferProvider
        });

        try {
          parsed = parseJsonObject(text);
          console.log(`Generated course "${info.title}" via ${provider.toUpperCase()} (${modelName}) on attempt ${attempt}`);
          break;
        } catch (parseErr) {
          console.warn(`Course JSON parse failed on attempt ${attempt} (${provider}): ${parseErr.message}`);
          preferProvider = provider === 'groq' ? 'gemini' : 'groq';
        }
      }

      if (!parsed) {
        throw new Error('AI returned a malformed course structure for this video. Please click Build Course again.');
      }

      const coursePayload = sanitizeCourseData(parsed, info, dailyMinutes);

      if (isMongoConnectedFn()) {
        const created = await Course.create({ userId: req.user.id, ...coursePayload });
        return res.status(201).json(created);
      }

      const now = new Date().toISOString();
      const localDoc = {
        _id: `course_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        userId: req.user.id,
        ...coursePayload,
        createdAt: now,
        updatedAt: now
      };
      localCourses.unshift(localDoc);
      saveLocalCourses(localCourses);
      res.status(201).json(localDoc);
    } catch (err) {
      console.error('Generate Course Error:', err);
      res.status(err.status || 400).json({ error: err.message || 'Could not build course from this video.' });
    }
  });

  router.get('/:id', requireAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const userId = req.user.id;
      let course = null;

      if (isMongoConnectedFn()) {
        if (!mongoose.Types.ObjectId.isValid(id)) return res.status(404).json({ error: 'Course not found.' });
        course = await Course.findOne({ _id: id, userId });
      } else {
        course = localCourses.find((c) => c._id === id && c.userId === userId) || null;
      }

      if (!course) return res.status(404).json({ error: 'Course not found.' });
      res.json(course);
    } catch (err) {
      console.error('Get Course Error:', err);
      res.status(500).json({ error: 'Could not load course.' });
    }
  });

  router.patch('/:id', requireAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const userId = req.user.id;
      const { dailyMinutes, lessonUpdate, placementKnownIndices, syncDurationSeconds } = req.body;

      let course = null;
      if (isMongoConnectedFn()) {
        if (!mongoose.Types.ObjectId.isValid(id)) return res.status(404).json({ error: 'Course not found.' });
        course = await Course.findOne({ _id: id, userId });
      } else {
        course = localCourses.find((c) => c._id === id && c.userId === userId) || null;
      }

      if (!course) return res.status(404).json({ error: 'Course not found.' });

      if ([30, 60, 90, 120].includes(Number(dailyMinutes))) {
        course.dailyMinutes = Number(dailyMinutes);
      }

      if (Number(syncDurationSeconds) >= 60) {
        const realSec = Math.floor(Number(syncDurationSeconds));
        if (Math.abs(realSec - (course.durationSeconds || 0)) > 60) {
          course.durationSeconds = realSec;
          course.lessons = rescaleLessonsToDuration(course.lessons, realSec);
        }
      }

      if (lessonUpdate && typeof lessonUpdate.index === 'number') {
        const target = course.lessons[lessonUpdate.index];
        if (target && ['todo', 'known', 'completed'].includes(lessonUpdate.status)) {
          target.status = lessonUpdate.status;
        }
      }

      if (Array.isArray(placementKnownIndices)) {
        course.placementDone = true;
        const knownSet = new Set(placementKnownIndices.map(Number));
        course.lessons.forEach((lesson, idx) => {
          if (knownSet.has(idx) && lesson.status !== 'completed') {
            lesson.status = 'known';
          } else if (!knownSet.has(idx) && lesson.status === 'known') {
            lesson.status = 'todo';
          }
        });
      }

      if (isMongoConnectedFn()) {
        await course.save();
      } else {
        course.updatedAt = new Date().toISOString();
        saveLocalCourses(localCourses);
      }

      res.json(course);
    } catch (err) {
      console.error('Update Course Error:', err);
      res.status(500).json({ error: 'Could not update course.' });
    }
  });

  router.post('/:id/notes', requireAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const userId = req.user.id;
      const text = String(req.body.text || '').trim();
      const timestamp = Math.max(0, Math.floor(Number(req.body.timestamp) || 0));
      const lessonIndex = Math.max(0, Math.floor(Number(req.body.lessonIndex) || 0));

      if (!text) return res.status(400).json({ error: 'Note text cannot be empty.' });

      let course = null;
      if (isMongoConnectedFn()) {
        if (!mongoose.Types.ObjectId.isValid(id)) return res.status(404).json({ error: 'Course not found.' });
        course = await Course.findOne({ _id: id, userId });
      } else {
        course = localCourses.find((c) => c._id === id && c.userId === userId) || null;
      }

      if (!course) return res.status(404).json({ error: 'Course not found.' });

      const noteObj = {
        timestamp,
        text,
        lessonIndex,
        createdAt: new Date().toISOString()
      };

      if (isMongoConnectedFn()) {
        course.pinnedNotes.push(noteObj);
        course.pinnedNotes.sort((a, b) => a.timestamp - b.timestamp);
        await course.save();
      } else {
        course.pinnedNotes.push({ _id: `n_${Date.now()}`, ...noteObj });
        course.pinnedNotes.sort((a, b) => a.timestamp - b.timestamp);
        course.updatedAt = new Date().toISOString();
        saveLocalCourses(localCourses);
      }

      res.status(201).json({ pinnedNotes: course.pinnedNotes });
    } catch (err) {
      console.error('Pin Note Error:', err);
      res.status(500).json({ error: 'Could not save pinned note.' });
    }
  });

  router.delete('/:id/notes/:noteId', requireAuth, async (req, res) => {
    try {
      const { id, noteId } = req.params;
      const userId = req.user.id;

      if (isMongoConnectedFn()) {
        if (!mongoose.Types.ObjectId.isValid(id)) return res.status(404).json({ error: 'Course not found.' });
        const course = await Course.findOne({ _id: id, userId });
        if (!course) return res.status(404).json({ error: 'Course not found.' });
        course.pinnedNotes = course.pinnedNotes.filter((n) => n._id.toString() !== noteId);
        await course.save();
        return res.json({ pinnedNotes: course.pinnedNotes });
      }

      const course = localCourses.find((c) => c._id === id && c.userId === userId);
      if (!course) return res.status(404).json({ error: 'Course not found.' });
      course.pinnedNotes = course.pinnedNotes.filter((n) => n._id !== noteId);
      saveLocalCourses(localCourses);
      res.json({ pinnedNotes: course.pinnedNotes });
    } catch (err) {
      console.error('Delete Note Error:', err);
      res.status(500).json({ error: 'Could not delete note.' });
    }
  });

  router.delete('/:id', requireAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const userId = req.user.id;

      if (isMongoConnectedFn()) {
        if (mongoose.Types.ObjectId.isValid(id)) {
          await Course.findOneAndDelete({ _id: id, userId });
        }
      } else {
        localCourses = localCourses.filter((c) => !(c._id === id && c.userId === userId));
        saveLocalCourses(localCourses);
      }
      res.json({ success: true });
    } catch (err) {
      console.error('Delete Course Error:', err);
      res.status(500).json({ error: 'Could not delete course.' });
    }
  });

  return router;
}