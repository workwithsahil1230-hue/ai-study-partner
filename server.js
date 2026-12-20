import express from 'express';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import Chat from './models/chat.js';
import User from './models/User.js';
import createCoursesRouter from './routes/courses.js';

dotenv.config();

const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse/lib/pdf-parse.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1); // Required on Render for secure cookies behind HTTPS proxy
app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================================
// AUTH CONFIGURATION (JWT in HttpOnly Cookie)
// ============================================================================
const AUTH_COOKIE = 'study_token';
const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER);
const jwtSecret = (process.env.JWT_SECRET || '').trim() || 'dev-local-jwt-secret-change-me';

if (!process.env.JWT_SECRET) {
  console.warn('Warning: JWT_SECRET not set in .env. Add a strong JWT_SECRET before deploying.');
}

function getCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
  };
}

function issueAuthCookie(res, user) {
  const payload = {
    id: user._id.toString(),
    name: user.name,
    email: user.email
  };
  const token = jwt.sign(payload, jwtSecret, { expiresIn: '7d' });
  res.cookie(AUTH_COOKIE, token, getCookieOptions());
  return payload;
}

function getAuthUserFromRequest(req) {
  const token = req.cookies?.[AUTH_COOKIE];
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, jwtSecret);
    return { id: decoded.id, name: decoded.name, email: decoded.email };
  } catch {
    return null;
  }
}

function requireAuth(req, res, next) {
  const user = getAuthUserFromRequest(req);
  if (!user) {
    return res.status(401).json({ error: 'Please log in to continue.' });
  }
  req.user = user;
  next();
}

// ============================================================================
// FILE UPLOADS: PDF Notes (Max 10 MB) + Images / Handwritten Notes (Max 8 MB)
// ============================================================================
const MAX_PDF_CHARS = 16000;
const pendingPdfs = new Map();
const pendingImages = new Map();

const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const isPdf =
      file.mimetype === 'application/pdf' ||
      file.originalname.toLowerCase().endsWith('.pdf');
    if (isPdf) cb(null, true);
    else cb(new Error('Only PDF files are allowed.'));
  }
});

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_IMAGE_MIMES.has(file.mimetype)) cb(null, true);
    else cb(new Error('Only JPG, PNG, WEBP, or GIF images are allowed.'));
  }
});

// ============================================================================
// STORAGE: MongoDB Atlas (Primary) OR Persistent Local Files (data/*.json)
// ============================================================================
let isMongoConnected = false;
const DATA_DIR = path.join(__dirname, 'data');
const LOCAL_CHATS_FILE = path.join(DATA_DIR, 'chats.json');
const LOCAL_USERS_FILE = path.join(DATA_DIR, 'users.json');

function loadJsonFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveJsonFile(filePath, data) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.error(`Could not save ${path.basename(filePath)}:`, err.message);
  }
}

let localChats = loadJsonFile(LOCAL_CHATS_FILE);
let localUsers = loadJsonFile(LOCAL_USERS_FILE);

const mongoUri = (process.env.MONGO_URI || '').trim();
if (mongoUri && !mongoUri.includes('your_mongodb_atlas_connection_string')) {
  mongoose
    .connect(mongoUri)
    .then(() => {
      isMongoConnected = true;
      console.log('Connected to MongoDB Atlas');
    })
    .catch((err) => {
      console.error('MongoDB failed, using local file storage:', err.message);
    });
} else {
  console.log('MONGO_URI not set — running in Local Mode (saved in data/).');
}

// ============================================================================
// AUTH API ROUTES
// ============================================================================
app.post('/api/auth/signup', async (req, res) => {
  try {
    const name = (req.body.name || '').trim();
    const email = (req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!name || name.length < 2) {
      return res.status(400).json({ error: 'Please enter your name (at least 2 characters).' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    let createdUser;

    if (isMongoConnected) {
      const exists = await User.findOne({ email });
      if (exists) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
      createdUser = await User.create({ name, email, passwordHash });
    } else {
      const exists = localUsers.find((u) => u.email === email);
      if (exists) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
      createdUser = {
        _id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name,
        email,
        passwordHash,
        createdAt: new Date().toISOString()
      };
      localUsers.push(createdUser);
      saveJsonFile(LOCAL_USERS_FILE, localUsers);
    }

    const userPayload = issueAuthCookie(res, createdUser);
    res.status(201).json({ user: userPayload });
  } catch (error) {
    console.error('Signup Error:', error);
    if (error.code === 11000) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }
    res.status(500).json({ error: 'Could not create account. Please try again.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!email || !password) {
      return res.status(400).json({ error: 'Please enter both email and password.' });
    }

    const user = isMongoConnected
      ? await User.findOne({ email })
      : localUsers.find((u) => u.email === email);

    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const userPayload = issueAuthCookie(res, user);
    res.json({ user: userPayload });
  } catch (error) {
    console.error('Login Error:', error);
    res.status(500).json({ error: 'Could not log in. Please try again.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie(AUTH_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/'
  });
  res.json({ success: true });
});

app.get('/api/auth/me', (req, res) => {
  const user = getAuthUserFromRequest(req);
  res.json({ user });
});

// ============================================================================
// AI PROVIDERS: Groq (Primary Text) + Gemini (Backup Text & Vision)
// ============================================================================
const groqApiKey = (process.env.GROQ_API_KEY || '').trim();
const geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();

const GROQ_BASE = 'https://api.groq.com/openai/v1';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

function buildUserPrompt(mode, question, isFollowUp, pdfName = '', pdfText = '', hasImage = false) {
  let contextBlock = '';
  if (pdfText) {
    contextBlock += `Use the following uploaded PDF notes ("${pdfName}") as your primary source material:\n---\n${pdfText}\n---\n\n`;
  }
  if (hasImage) {
    contextBlock += `Carefully read any handwriting, equations, diagrams, or textbook text in the attached image and base your response on it.\n\n`;
  }

  if (mode === 'Quiz') {
    return `${contextBlock}Create a 4-question multiple-choice quiz based on the request${isFollowUp ? ' and our conversation' : ''}.
Return ONLY valid JSON (no markdown fences, no extra text before or after) in this exact structure:
{
  "type": "quiz",
  "topic": "Short Quiz Title",
  "questions": [
    {
      "question": "Clear question text?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "explanation": "One concise sentence explaining why this answer is correct."
    }
  ]
}

Request: ${question}`;
  }

  if (mode === 'Flashcards') {
    return `${contextBlock}Create 6 high-yield active-recall flashcards based on the request${isFollowUp ? ' and our conversation' : ''}.
Return ONLY valid JSON (no markdown fences, no extra text before or after) in this exact structure:
{
  "type": "flashcards",
  "topic": "Short Deck Title",
  "cards": [
    {
      "front": "Term or question on the front",
      "back": "Clear, concise answer on the back"
    }
  ]
}

Request: ${question}`;
  }

  if (isFollowUp) {
    const modeNote = {
      Explain: 'Answer this follow-up clearly in simple words based on our conversation and any attached notes or image.',
      Summary: 'Answer this follow-up as 5 crisp bullet points with bold key terms.'
    };
    return `${contextBlock}${modeNote[mode] || modeNote.Explain}\n\nFollow-up: ${question}`;
  }

  if (mode === 'Summary') {
    return `${contextBlock}Summarize the key points into 5 to 7 crisp bullet points for 60-second exam revision. Bold key terms.

Request: ${question}`;
  }

  return `${contextBlock}Explain this clearly and concisely in simple words:
1. Short plain-English definition or overview
2. Step-by-step explanation or solution
3. One relatable real-world example (or key formula/rule)
4. Quick 1-line exam takeaway

Request: ${question}`;
}

// --- 1. GROQ (Text Only) ---
let cachedGroqModels = [];
let groqModelsPromise = null;

async function getGroqModels() {
  if (!groqApiKey) return [];
  if (cachedGroqModels.length > 0) return cachedGroqModels;
  if (groqModelsPromise) return groqModelsPromise;

  groqModelsPromise = (async () => {
    const discovered = [];
    try {
      const res = await fetch(`${GROQ_BASE}/models`, {
        headers: { Authorization: `Bearer ${groqApiKey}` }
      });
      if (res.ok) {
        const data = await res.json();
        for (const m of data.data || []) {
          const id = m.id || '';
          const isExcluded = /whisper|orpheus|guard|safeguard|tts|audio|vision|embed|compound/i.test(id);
          if (id && !isExcluded) discovered.push(id);
        }
      }
    } catch (err) {
      console.error('Could not list Groq models:', err.message);
    }

    const priority = (name) => {
      if (name === 'openai/gpt-oss-20b') return 0;
      if (name === 'openai/gpt-oss-120b') return 1;
      if (name.includes('qwen3.8')) return 2;
      if (name.includes('gpt-oss')) return 3;
      if (name.includes('llama')) return 4;
      if (name.includes('qwen')) return 5;
      return 6;
    };

    discovered.sort((a, b) => priority(a) - priority(b));
    cachedGroqModels = discovered.length > 0
      ? discovered
      : ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b'];

    console.log('Groq ready models:', cachedGroqModels.slice(0, 4).join(', '));
    return cachedGroqModels;
  })();

  return groqModelsPromise;
}

function pinGroqModel(modelName) {
  cachedGroqModels = [modelName, ...cachedGroqModels.filter((m) => m !== modelName)];
}

function getGroqFastExtras(modelName) {
  if (modelName.includes('gpt-oss')) return { reasoning_effort: 'low', include_reasoning: false };
  if (modelName.includes('qwen3.8')) return { reasoning_effort: 'none' };
  return null;
}

async function openGroqStream(history, prompt, options = {}) {
  if (!groqApiKey) return null;

  const models = await getGroqModels();
  let lastError = null;
  const jsonMode = Boolean(options.jsonMode);

  const systemMsg = jsonMode
    ? 'You are an expert curriculum designer. Always respond with a single strictly valid JSON object and nothing else.'
    : 'You are a clear, concise, supportive AI Study Partner.';

  const messages = [
    { role: 'system', content: systemMsg },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: prompt }
  ];

  for (const modelName of models) {
    const fastExtras = getGroqFastExtras(modelName);
    const jsonExtras = jsonMode ? { response_format: { type: 'json_object' } } : {};

    // Try with strict JSON + fast extras first, then fallback smoothly if a model rejects an extra param
    const variants = [];
    if (fastExtras && jsonMode) {
      variants.push({ ...fastExtras, ...jsonExtras });
      variants.push({ ...jsonExtras });
      variants.push({ ...fastExtras });
      variants.push({});
    } else if (fastExtras) {
      variants.push({ ...fastExtras });
      variants.push({});
    } else if (jsonMode) {
      variants.push({ ...jsonExtras });
      variants.push({});
    } else {
      variants.push({});
    }

    for (let i = 0; i < variants.length; i++) {
      const body = {
        model: modelName,
        messages,
        temperature: jsonMode ? 0.2 : 0.4,
        max_tokens: jsonMode ? 6000 : 2500,
        stream: true,
        ...variants[i]
      };

      const upstream = await fetch(`${GROQ_BASE}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${groqApiKey}`
        },
        body: JSON.stringify(body)
      });

      if (upstream.ok && upstream.body) {
        pinGroqModel(modelName);
        return { provider: 'groq', modelName, upstream };
      }

      const errText = await upstream.text().catch(() => '');
      let errMsg = errText || `HTTP ${upstream.status}`;
      try {
        errMsg = JSON.parse(errText).error?.message || errMsg;
      } catch {}

      lastError = { status: upstream.status, message: errMsg };
      if (upstream.status === 400 && i < variants.length - 1) continue;
      console.log(`Groq skipping ${modelName} (${upstream.status}): ${errMsg}`);
      break;
    }
  }

  throw lastError || { status: 503, message: 'Groq did not respond.' };
}

async function pipeGroqSSE(upstream, res) {
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullAnswer = '';

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;

    try {
      const parsed = JSON.parse(payload);
      const deltaText = parsed.choices?.[0]?.delta?.content || '';
      if (deltaText) {
        fullAnswer += deltaText;
        res.write(deltaText);
      }
    } catch {}
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) processLine(line);
  }

  buffer += decoder.decode();
  if (buffer.trim()) processLine(buffer);
  return fullAnswer;
}

// --- 2. GEMINI (Text + Multimodal Vision) ---
let cachedGeminiModels = [];
let geminiModelsPromise = null;

function getGeminiFastConfig(modelName) {
  if (/^gemini-(3|4)/i.test(modelName)) return { thinkingConfig: { thinkingLevel: 'LOW' } };
  if (/^gemini-2\.5/i.test(modelName)) return { thinkingConfig: { thinkingBudget: 0 } };
  return null;
}

async function getGeminiModels() {
  if (!geminiApiKey) return [];
  if (cachedGeminiModels.length > 0) return cachedGeminiModels;
  if (geminiModelsPromise) return geminiModelsPromise;

  geminiModelsPromise = (async () => {
    const discovered = [];
    try {
      const res = await fetch(`${GEMINI_BASE}/models?pageSize=100`, {
        headers: { 'x-goog-api-key': geminiApiKey }
      });
      if (res.ok) {
        const data = await res.json();
        for (const m of data.models || []) {
          const id = (m.name || '').replace(/^models\//, '');
          const methods = m.supportedGenerationMethods || [];
          const supportsText = methods.length === 0 || methods.includes('generateContent');
          const isExcluded = /embedding|imagen|image|veo|tts|audio|aqa|robotics|computer-use|deep-research|live/i.test(id);
          const isTextModel = /^(gemini|gemma)/i.test(id);
          if (id && supportsText && isTextModel && !isExcluded) discovered.push(id);
        }
      }
    } catch (err) {
      console.error('Could not list Gemini models:', err.message);
    }

    const priority = (name) => {
      if (name === 'gemini-3.1-flash-lite') return 0;
      if (name === 'gemini-flash-lite-latest') return 1;
      if (name.includes('flash-lite') && !name.includes('preview')) return 2;
      if (name.includes('flash-lite')) return 3;
      if (name.includes('flash') && !name.includes('preview')) return 4;
      if (name.includes('flash')) return 5;
      if (name.includes('gemma')) return 6;
      if (name.includes('pro')) return 7;
      return 8;
    };

    discovered.sort((a, b) => priority(a) - priority(b));
    cachedGeminiModels = discovered.length > 0
      ? discovered
      : ['gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.8-flash'];

    console.log('Gemini ready models:', cachedGeminiModels.slice(0, 4).join(', '));
    return cachedGeminiModels;
  })();

  return geminiModelsPromise;
}

function pinGeminiModel(modelName) {
  cachedGeminiModels = [modelName, ...cachedGeminiModels.filter((m) => m !== modelName)];
}

async function openGeminiStream(history, prompt, imageAttachment = null, options = {}) {
  if (!geminiApiKey) return null;

  const jsonMode = Boolean(options.jsonMode);
  let models = await getGeminiModels();
  if (imageAttachment || jsonMode) {
    const geminiOnly = models.filter((m) => /^gemini/i.test(m));
    if (geminiOnly.length > 0) models = geminiOnly;
  }

  let lastError = null;

  const userParts = [{ text: prompt }];
  if (imageAttachment) {
    userParts.push({
      inlineData: {
        mimeType: imageAttachment.mimeType,
        data: imageAttachment.base64Data
      }
    });
  }

  const contents = [
    ...history.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    })),
    { role: 'user', parts: userParts }
  ];

  for (const modelName of models) {
    const fastConfig = getGeminiFastConfig(modelName);
    const jsonBase = jsonMode
      ? { responseMimeType: 'application/json', maxOutputTokens: 8192, temperature: 0.2 }
      : {};

    const configs = [];
    if (fastConfig && jsonMode) {
      configs.push({ ...fastConfig, ...jsonBase });
      configs.push({ ...jsonBase });
      configs.push({ ...fastConfig });
      configs.push(null);
    } else if (fastConfig) {
      configs.push({ ...fastConfig });
      configs.push(null);
    } else if (jsonMode) {
      configs.push({ ...jsonBase });
      configs.push(null);
    } else {
      configs.push(null);
    }

    for (let i = 0; i < configs.length; i++) {
      const generationConfig = configs[i];
      const body = { contents };
      if (generationConfig) body.generationConfig = generationConfig;

      const url = `${GEMINI_BASE}/models/${encodeURIComponent(modelName)}:streamGenerateContent?alt=sse`;
      const upstream = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': geminiApiKey
        },
        body: JSON.stringify(body)
      });

      if (upstream.ok && upstream.body) {
        pinGeminiModel(modelName);
        return { provider: 'gemini', modelName, upstream };
      }

      const errText = await upstream.text().catch(() => '');
      let errMsg = errText || `HTTP ${upstream.status}`;
      try {
        errMsg = JSON.parse(errText).error?.message || errMsg;
      } catch {}

      lastError = { status: upstream.status, message: errMsg };
      if (upstream.status === 400 && i < configs.length - 1) continue;
      console.log(`Gemini skipping ${modelName} (${upstream.status}): ${errMsg}`);
      break;
    }
  }

  throw lastError || { status: 503, message: 'Gemini did not respond.' };
}

async function pipeGeminiSSE(upstream, res) {
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullAnswer = '';

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;

    try {
      const parsed = JSON.parse(payload);
      const parts = parsed.candidates?.[0]?.content?.parts || [];
      for (const part of parts) {
        if (part.text && !part.thought) {
          fullAnswer += part.text;
          res.write(part.text);
        }
      }
    } catch {}
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) processLine(line);
  }

  buffer += decoder.decode();
  if (buffer.trim()) processLine(buffer);
  return fullAnswer;
}

async function openBestAIStream(history, prompt, imageAttachment = null, options = {}) {
  if (imageAttachment) {
    if (!geminiApiKey) {
      throw { status: 400, message: 'GEMINI_API_KEY is required in .env to analyze uploaded images.' };
    }
    return await openGeminiStream(history, prompt, imageAttachment, options);
  }

  const order =
    options.preferProvider === 'gemini'
      ? ['gemini', 'groq']
      : ['groq', 'gemini'];

  let lastError = null;

  for (const provider of order) {
    if (provider === 'groq' && groqApiKey) {
      try {
        return await openGroqStream(history, prompt, options);
      } catch (err) {
        lastError = err;
        console.log(`Groq unavailable (${err.status || err.message}). Trying backup provider...`);
      }
    }
    if (provider === 'gemini' && geminiApiKey) {
      try {
        return await openGeminiStream(history, prompt, null, options);
      } catch (err) {
        lastError = err;
        console.log(`Gemini unavailable (${err.status || err.message}). Trying backup provider...`);
      }
    }
  }

  throw lastError || { status: 500, message: 'No AI API key configured in .env.' };
}

// Non-streaming helper used by YouTube Courses generator (supports strict JSON mode)
async function generateAIText(prompt, options = {}) {
  const { provider, modelName, upstream } = await openBestAIStream([], prompt, null, options);
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';

  const parseLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;

    try {
      const parsed = JSON.parse(payload);
      if (provider === 'groq') {
        fullText += parsed.choices?.[0]?.delta?.content || '';
      } else {
        const parts = parsed.candidates?.[0]?.content?.parts || [];
        for (const p of parts) {
          if (p.text && !p.thought) fullText += p.text;
        }
      }
    } catch {}
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) parseLine(line);
  }

  buffer += decoder.decode();
  if (buffer.trim()) parseLine(buffer);

  return { text: fullText, provider, modelName };
}

// ============================================================================
// PROTECTED UPLOAD, CHAT HISTORY & COURSES API ROUTES
// ============================================================================
app.post('/api/upload-pdf', requireAuth, (req, res) => {
  pdfUpload.single('pdf')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'Could not upload PDF.' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Please select a PDF file.' });
    }

    try {
      const parsed = await pdfParse(req.file.buffer);
      const cleanText = (parsed.text || '').replace(/\s+/g, ' ').trim();

      if (!cleanText) {
        return res.status(400).json({
          error: 'No readable text found in this PDF. Tip: For scanned pages, upload a screenshot/photo using the Image button.'
        });
      }

      const trimmedText = cleanText.slice(0, MAX_PDF_CHARS);
      const pdfId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      pendingPdfs.set(pdfId, {
        userId: req.user.id,
        pdfName: req.file.originalname,
        pdfText: trimmedText,
        pages: parsed.numpages || 1
      });

      if (pendingPdfs.size > 40) {
        pendingPdfs.delete(pendingPdfs.keys().next().value);
      }

      res.json({
        pdfId,
        pdfName: req.file.originalname,
        pages: parsed.numpages || 1,
        truncated: cleanText.length > MAX_PDF_CHARS
      });
    } catch (parseErr) {
      console.error('PDF Parse Error:', parseErr);
      res.status(400).json({ error: 'Could not read this PDF file. Please try another PDF.' });
    }
  });
});

app.post('/api/upload-image', requireAuth, (req, res) => {
  imageUpload.single('image')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'Could not upload image.' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Please select an image file.' });
    }

    const imageId = `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    pendingImages.set(imageId, {
      userId: req.user.id,
      imageName: req.file.originalname,
      mimeType: req.file.mimetype,
      base64Data: req.file.buffer.toString('base64')
    });

    if (pendingImages.size > 40) {
      pendingImages.delete(pendingImages.keys().next().value);
    }

    res.json({
      imageId,
      imageName: req.file.originalname,
      mimeType: req.file.mimetype
    });
  });
});

app.post('/api/chat', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { chatId, pdfId, imageId, question = '', mode = 'Explain' } = req.body;

    const validModes = ['Explain', 'Summary', 'Quiz', 'Flashcards'];
    const safeMode = validModes.includes(mode) ? mode : 'Explain';

    const rawPendingImg = imageId ? pendingImages.get(imageId) : null;
    const pendingImage = rawPendingImg && rawPendingImg.userId === userId ? rawPendingImg : null;

    let cleanQuestion = String(question || '').trim();
    if (!cleanQuestion && pendingImage) {
      const defaults = {
        Explain: 'Explain and solve everything shown in this image step by step.',
        Summary: 'Summarize the key notes and concepts shown in this image.',
        Quiz: 'Create a practice quiz based on the content in this image.',
        Flashcards: 'Create study flashcards from the content in this image.'
      };
      cleanQuestion = defaults[safeMode];
    }

    if (!cleanQuestion) {
      return res.status(400).json({ error: 'Please enter a topic, question, or upload an image.' });
    }

    if (!groqApiKey && !geminiApiKey) {
      return res.status(500).json({ error: 'Add GROQ_API_KEY and/or GEMINI_API_KEY in your .env file.' });
    }

    let existingChat = null;
    if (chatId) {
      if (isMongoConnected && mongoose.Types.ObjectId.isValid(chatId)) {
        existingChat = await Chat.findOne({ _id: chatId, userId });
      } else if (!isMongoConnected) {
        existingChat = localChats.find((c) => c._id === chatId && c.userId === userId) || null;
      }
    }

    const rawPendingPdf = pdfId ? pendingPdfs.get(pdfId) : null;
    const pendingPdf = rawPendingPdf && rawPendingPdf.userId === userId ? rawPendingPdf : null;
    const activePdfName = pendingPdf?.pdfName || existingChat?.pdfName || '';
    const activePdfText = pendingPdf?.pdfText || existingChat?.pdfText || '';

    const previousMessages = existingChat ? existingChat.messages.slice(-10) : [];
    const prompt = buildUserPrompt(
      safeMode,
      cleanQuestion,
      previousMessages.length > 0,
      activePdfName,
      activePdfText,
      Boolean(pendingImage)
    );

    const { provider, modelName, upstream } = await openBestAIStream(
      previousMessages,
      prompt,
      pendingImage,
      { jsonMode: safeMode === 'Quiz' || safeMode === 'Flashcards' }
    );
    console.log(
      `Streaming via ${provider.toUpperCase()} (${modelName})${pendingImage ? ' [VISION]' : ''} for ${req.user.email}`
    );

    const activeChatId = existingChat
      ? existingChat._id.toString()
      : isMongoConnected
        ? new mongoose.Types.ObjectId().toString()
        : Date.now().toString();

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Chat-Id', activeChatId);
    res.setHeader('X-AI-Provider', provider);
    res.setHeader('X-Model-Used', modelName);

    let fullAnswer =
      provider === 'groq'
        ? await pipeGroqSSE(upstream, res)
        : await pipeGeminiSSE(upstream, res);

    if (!fullAnswer) {
      fullAnswer = 'No response generated. Please try again.';
      res.write(fullAnswer);
    }

    const now = new Date().toISOString();
    const userMsg = {
      role: 'user',
      mode: safeMode,
      attachmentName: pendingImage ? pendingImage.imageName : '',
      content: cleanQuestion,
      createdAt: now
    };
    const assistantMsg = {
      role: 'assistant',
      mode: safeMode,
      attachmentName: '',
      content: fullAnswer,
      createdAt: now
    };

    const rawTitle = pendingImage && !String(question || '').trim()
      ? `Image: ${pendingImage.imageName}`
      : cleanQuestion;
    const autoTitle = rawTitle.length > 48 ? `${rawTitle.slice(0, 48)}...` : rawTitle;

    if (isMongoConnected) {
      if (existingChat) {
        existingChat.mode = safeMode;
        if (pendingPdf) {
          existingChat.pdfName = pendingPdf.pdfName;
          existingChat.pdfText = pendingPdf.pdfText;
        }
        existingChat.messages.push(userMsg, assistantMsg);
        await existingChat.save();
      } else {
        await Chat.create({
          _id: activeChatId,
          userId,
          title: autoTitle,
          mode: safeMode,
          pdfName: activePdfName,
          pdfText: activePdfText,
          messages: [userMsg, assistantMsg]
        });
      }
    } else {
      if (existingChat) {
        existingChat.mode = safeMode;
        if (pendingPdf) {
          existingChat.pdfName = pendingPdf.pdfName;
          existingChat.pdfText = pendingPdf.pdfText;
        }
        existingChat.messages.push(userMsg, assistantMsg);
        existingChat.updatedAt = now;
        localChats = [existingChat, ...localChats.filter((c) => c._id !== existingChat._id)];
      } else {
        localChats.unshift({
          _id: activeChatId,
          userId,
          title: autoTitle,
          mode: safeMode,
          pdfName: activePdfName,
          pdfText: activePdfText,
          messages: [userMsg, assistantMsg],
          createdAt: now,
          updatedAt: now
        });
      }
      saveJsonFile(LOCAL_CHATS_FILE, localChats);
    }

    if (pdfId && pendingPdf) pendingPdfs.delete(pdfId);
    if (imageId && pendingImage) pendingImages.delete(imageId);

    res.end();
  } catch (error) {
    console.error('AI API Error:', error);
    if (res.headersSent) return res.end();

    if (error.status === 503) {
      return res.status(503).json({ error: 'AI servers are busy right now. Please try again in a few seconds.' });
    }
    if (error.status === 429) {
      return res.status(429).json({ error: 'Rate limit reached. Please wait 30 seconds and try again.' });
    }
    if (error.status === 401 || error.status === 403) {
      return res.status(error.status).json({ error: 'Invalid API key. Check GROQ_API_KEY and GEMINI_API_KEY in .env.' });
    }
    res.status(error.status || 500).json({ error: error.message || 'Could not get a response from AI providers.' });
  }
});

app.delete('/api/chats/:id/pdf', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    if (isMongoConnected) {
      if (mongoose.Types.ObjectId.isValid(id)) {
        await Chat.findOneAndUpdate({ _id: id, userId }, { pdfName: '', pdfText: '' });
      }
    } else {
      const chat = localChats.find((c) => c._id === id && c.userId === userId);
      if (chat) {
        chat.pdfName = '';
        chat.pdfText = '';
        saveJsonFile(LOCAL_CHATS_FILE, localChats);
      }
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Detach PDF Error:', error);
    res.status(500).json({ error: 'Could not remove PDF.' });
  }
});

app.get('/api/chats', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;

    if (isMongoConnected) {
      const chats = await Chat.find({ userId }).select('-pdfText').sort({ updatedAt: -1 }).limit(50);
      return res.json(
        chats.map((c) => ({
          _id: c._id,
          title: c.title,
          mode: c.mode,
          pdfName: c.pdfName || '',
          messageCount: c.messages.length,
          updatedAt: c.updatedAt
        }))
      );
    }

    const userChats = localChats.filter((c) => c.userId === userId).slice(0, 50);
    res.json(
      userChats.map((c) => ({
        _id: c._id,
        title: c.title,
        mode: c.mode,
        pdfName: c.pdfName || '',
        messageCount: c.messages.length,
        updatedAt: c.updatedAt
      }))
    );
  } catch (error) {
    console.error('Chats List Error:', error);
    res.status(500).json({ error: 'Could not load chat history.' });
  }
});

app.get('/api/chats/:id', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;
    let chat = null;

    if (isMongoConnected) {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(404).json({ error: 'Chat not found.' });
      }
      chat = await Chat.findOne({ _id: id, userId }).select('-pdfText');
    } else {
      const found = localChats.find((c) => c._id === id && c.userId === userId);
      if (found) {
        const { pdfText, ...rest } = found;
        chat = rest;
      }
    }

    if (!chat) return res.status(404).json({ error: 'Chat not found.' });
    res.json(chat);
  } catch (error) {
    console.error('Chat Load Error:', error);
    res.status(500).json({ error: 'Could not load chat.' });
  }
});

app.delete('/api/chats/:id', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    if (isMongoConnected) {
      if (mongoose.Types.ObjectId.isValid(id)) {
        await Chat.findOneAndDelete({ _id: id, userId });
      }
    } else {
      localChats = localChats.filter((c) => !(c._id === id && c.userId === userId));
      saveJsonFile(LOCAL_CHATS_FILE, localChats);
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Delete Chat Error:', error);
    res.status(500).json({ error: 'Could not delete chat.' });
  }
});

app.use(
  '/api/courses',
  createCoursesRouter({
    requireAuth,
    isMongoConnectedFn: () => isMongoConnected,
    generateAIText,
    DATA_DIR
  })
);

app.get('/api/status', (req, res) => {
  const providers = [];
  if (groqApiKey) providers.push('Groq');
  if (geminiApiKey) providers.push('Gemini');

  res.json({
    status: 'ok',
    database: isMongoConnected ? 'MongoDB Atlas' : 'Local Mode',
    providers
  });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`AI Study Partner running at http://localhost:${PORT}`);
  if (groqApiKey) getGroqModels();
  if (geminiApiKey) getGeminiModels();
});