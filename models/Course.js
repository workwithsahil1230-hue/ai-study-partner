import mongoose from 'mongoose';

const quizQuestionSchema = new mongoose.Schema({
  question: { type: String, required: true },
  options: [{ type: String }],
  correctIndex: { type: Number, default: 0 },
  explanation: { type: String, default: '' },
  timestamp: { type: Number, default: 0 }
});

const lessonSchema = new mongoose.Schema({
  title: { type: String, required: true },
  startTime: { type: Number, default: 0 },
  endTime: { type: Number, default: 300 },
  durationMinutes: { type: Number, default: 5 },
  status: {
    type: String,
    enum: ['todo', 'known', 'completed'],
    default: 'todo'
  },
  notes: { type: String, default: '' },
  quiz: [quizQuestionSchema]
});

const placementQuestionSchema = new mongoose.Schema({
  question: { type: String, required: true },
  options: [{ type: String }],
  correctIndex: { type: Number, default: 0 },
  lessonIndex: { type: Number, default: 0 }
});

const pinnedNoteSchema = new mongoose.Schema({
  timestamp: { type: Number, required: true },
  text: { type: String, required: true },
  lessonIndex: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now }
});

const courseSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, index: true },
    videoId: { type: String, required: true },
    videoUrl: { type: String, required: true },
    title: { type: String, required: true, trim: true },
    channel: { type: String, default: 'YouTube' },
    durationSeconds: { type: Number, default: 1800 },
    dailyMinutes: { type: Number, default: 60 },
    placementDone: { type: Boolean, default: false },
    placementTest: [placementQuestionSchema],
    lessons: [lessonSchema],
    pinnedNotes: [pinnedNoteSchema]
  },
  { timestamps: true }
);

export default mongoose.model('Course', courseSchema);