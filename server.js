import express from 'express';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import Chat from './models/chat.js';

dotenv.config();

const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse/lib/pdf-parse.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================================
// PDF UPLOAD SETUP (In-Memory, Max 10 MB)
// ============================================================================
const MAX_PDF_CHARS = 16000;
const pendingPdfs = new Map();

const upload = multer({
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

// ============================================================================
// STORAGE: MongoDB Atlas (if configured) OR Persistent Local File (data/chats.json)
// ============================================================================
let isMongoConnected = false;
const DATA_DIR = path.join(__dirname, 'data');
const LOCAL_CHATS_FILE = path.join(DATA_DIR, 'chats.json');

function loadLocalChats() {
  try {
    if (!fs.existsSync(LOCAL_CHATS_FILE)) return [];
    const raw = fs.readFileSync(LOCAL_CHATS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalChats(chats) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(LOCAL_CHATS_FILE, JSON.stringify(chats, null, 2), 'utf-8');
  } catch (err) {
    console.error('Could not save local chats:', err.message);
  }
}

let localChats = loadLocalChats();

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
  console.log('MONGO_URI not set — running in Local Mode (saved to data/chats.json).');
}

// ============================================================================
// AI PROVIDERS: Groq (Primary) + Gemini (Backup)
// ============================================================================
const groqApiKey = (process.env.GROQ_API_KEY || '').trim();
const geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();

const GROQ_BASE = 'https://api.groq.com/openai/v1';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

function buildUserPrompt(mode, question, isFollowUp, pdfName = '', pdfText = '') {
  let pdfBlock = '';
  if (pdfText) {
    pdfBlock = `Use the following uploaded PDF notes ("${pdfName}") as your primary source material:\n---\n${pdfText}\n---\n\n`;
  }

  if (isFollowUp) {
    const modeNote = {
      Explain: 'Answer this follow-up clearly in simple words based on our conversation and any attached PDF notes.',
      Summary: 'Answer this follow-up as 5 crisp bullet points with bold key terms.',
      Quiz: 'Create 3 short multiple-choice questions (A, B, C, D) based on our conversation and any attached PDF notes, with a brief **Answer Key** at the bottom.',
      Flashcards: 'Create 5 short flashcards based on our conversation and any attached PDF notes formatted as **Card 1**, **Q:** ..., **A:** ...'
    };
    return `${pdfBlock}${modeNote[mode] || modeNote.Explain}\n\nFollow-up: ${question}`;
  }

  const prompts = {
    Explain: `${pdfBlock}Explain this clearly and concisely in simple words:
1. Short plain-English definition
2. How it works (3-4 brief steps)
3. One relatable real-world example
4. Quick 1-line exam takeaway

Request: ${question}`,

    Summary: `${pdfBlock}Summarize the key points into 5 to 7 crisp bullet points for 60-second exam revision. Bold key terms.

Request: ${question}`,

    Quiz: `${pdfBlock}Create 3 short multiple-choice questions (A, B, C, D) based on the request and notes. Put a brief **Answer Key** at the bottom.

Request: ${question}`,

    Flashcards: `${pdfBlock}Create 5 short active-recall flashcards formatted as:
**Card 1**
**Q:** ...
**A:** ...

Request: ${question}`
  };

  return prompts[mode] || prompts.Explain;
}

// --- 1. GROQ ---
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

async function openGroqStream(history, prompt) {
  if (!groqApiKey) return null;

  const models = await getGroqModels();
  let lastError = null;

  const messages = [
    { role: 'system', content: 'You are a clear, concise, supportive AI Study Partner.' },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: prompt }
  ];

  for (const modelName of models) {
    const fastExtras = getGroqFastExtras(modelName);
    const variants = fastExtras ? [fastExtras, null] : [null];

    for (const extras of variants) {
      const body = {
        model: modelName,
        messages,
        temperature: 0.5,
        stream: true,
        ...(extras || {})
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
      if (upstream.status === 400 && extras) continue;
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

// --- 2. GEMINI ---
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

async function openGeminiStream(history, prompt) {
  if (!geminiApiKey) return null;

  const models = await getGeminiModels();
  let lastError = null;

  const contents = [
    ...history.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    })),
    { role: 'user', parts: [{ text: prompt }] }
  ];

  for (const modelName of models) {
    const fastConfig = getGeminiFastConfig(modelName);
    const configs = fastConfig ? [fastConfig, null] : [null];

    for (const generationConfig of configs) {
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
      if (upstream.status === 400 && generationConfig) continue;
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

async function openBestAIStream(history, prompt) {
  let lastError = null;

  if (groqApiKey) {
    try {
      return await openGroqStream(history, prompt);
    } catch (err) {
      lastError = err;
      console.log(`Groq unavailable (${err.status || err.message}). Falling back to Gemini...`);
    }
  }

  if (geminiApiKey) {
    try {
      return await openGeminiStream(history, prompt);
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || { status: 500, message: 'No AI API key configured in .env.' };
}

// ============================================================================
// PDF & CHAT HISTORY API ROUTES
// ============================================================================

// POST /api/upload-pdf — Extract text from uploaded PDF
app.post('/api/upload-pdf', (req, res) => {
  upload.single('pdf')(req, res, async (err) => {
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
          error: 'No readable text found in this PDF. (Scanned image-only PDFs are not supported yet.)'
        });
      }

      const trimmedText = cleanText.slice(0, MAX_PDF_CHARS);
      const pdfId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      pendingPdfs.set(pdfId, {
        pdfName: req.file.originalname,
        pdfText: trimmedText,
        pages: parsed.numpages || 1
      });

      // Keep temporary map bounded
      if (pendingPdfs.size > 30) {
        const oldestKey = pendingPdfs.keys().next().value;
        pendingPdfs.delete(oldestKey);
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

// POST /api/chat — Send a message (with optional uploaded PDF) & stream reply
app.post('/api/chat', async (req, res) => {
  try {
    const { chatId, pdfId, question, mode = 'Explain' } = req.body;

    if (!question || !question.trim()) {
      return res.status(400).json({ error: 'Please enter a topic or question.' });
    }

    if (!groqApiKey && !geminiApiKey) {
      return res.status(500).json({ error: 'Add GROQ_API_KEY and/or GEMINI_API_KEY in your .env file.' });
    }

    const validModes = ['Explain', 'Summary', 'Quiz', 'Flashcards'];
    const safeMode = validModes.includes(mode) ? mode : 'Explain';
    const cleanQuestion = question.trim();

    // Load existing chat if chatId was provided
    let existingChat = null;
    if (chatId) {
      if (isMongoConnected && mongoose.Types.ObjectId.isValid(chatId)) {
        existingChat = await Chat.findById(chatId);
      } else if (!isMongoConnected) {
        existingChat = localChats.find((c) => c._id === chatId) || null;
      }
    }

    // Resolve PDF context (either newly uploaded pdfId or already attached to this chat)
    const pendingPdf = pdfId ? pendingPdfs.get(pdfId) : null;
    const activePdfName = pendingPdf?.pdfName || existingChat?.pdfName || '';
    const activePdfText = pendingPdf?.pdfText || existingChat?.pdfText || '';

    const previousMessages = existingChat ? existingChat.messages.slice(-10) : [];
    const prompt = buildUserPrompt(
      safeMode,
      cleanQuestion,
      previousMessages.length > 0,
      activePdfName,
      activePdfText
    );

    const { provider, modelName, upstream } = await openBestAIStream(previousMessages, prompt);
    console.log(`Streaming via ${provider.toUpperCase()} (${modelName})${activePdfName ? ` [PDF: ${activePdfName}]` : ''}`);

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
    const userMsg = { role: 'user', mode: safeMode, content: cleanQuestion, createdAt: now };
    const assistantMsg = { role: 'assistant', mode: safeMode, content: fullAnswer, createdAt: now };
    const autoTitle = cleanQuestion.length > 48 ? `${cleanQuestion.slice(0, 48)}...` : cleanQuestion;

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
          title: autoTitle,
          mode: safeMode,
          pdfName: activePdfName,
          pdfText: activePdfText,
          messages: [userMsg, assistantMsg],
          createdAt: now,
          updatedAt: now
        });
      }
      if (localChats.length > 50) localChats.pop();
      saveLocalChats(localChats);
    }

    if (pdfId && pendingPdf) {
      pendingPdfs.delete(pdfId);
    }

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
    res.status(500).json({ error: error.message || 'Could not get a response from AI providers.' });
  }
});

// DELETE /api/chats/:id/pdf — Detach a PDF from an existing chat
app.delete('/api/chats/:id/pdf', async (req, res) => {
  try {
    const { id } = req.params;
    if (isMongoConnected) {
      if (mongoose.Types.ObjectId.isValid(id)) {
        await Chat.findByIdAndUpdate(id, { pdfName: '', pdfText: '' });
      }
    } else {
      const chat = localChats.find((c) => c._id === id);
      if (chat) {
        chat.pdfName = '';
        chat.pdfText = '';
        saveLocalChats(localChats);
      }
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Detach PDF Error:', error);
    res.status(500).json({ error: 'Could not remove PDF.' });
  }
});

// GET /api/chats — List all saved chats for the sidebar
app.get('/api/chats', async (req, res) => {
  try {
    if (isMongoConnected) {
      const chats = await Chat.find().select('-pdfText').sort({ updatedAt: -1 }).limit(50);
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

    res.json(
      localChats.map((c) => ({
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

// GET /api/chats/:id — Load all messages of one chat
app.get('/api/chats/:id', async (req, res) => {
  try {
    const { id } = req.params;
    let chat = null;

    if (isMongoConnected) {
      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(404).json({ error: 'Chat not found.' });
      }
      chat = await Chat.findById(id).select('-pdfText');
    } else {
      const found = localChats.find((c) => c._id === id);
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

// DELETE /api/chats/:id — Delete one chat from history
app.delete('/api/chats/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (isMongoConnected) {
      if (mongoose.Types.ObjectId.isValid(id)) {
        await Chat.findByIdAndDelete(id);
      }
    } else {
      localChats = localChats.filter((c) => c._id !== id);
      saveLocalChats(localChats);
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Delete Chat Error:', error);
    res.status(500).json({ error: 'Could not delete chat.' });
  }
});

// GET /api/status — Check server, database, and active providers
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