import mongoose from 'mongoose';

const noteSchema = new mongoose.Schema({
  mode: {
    type: String,
    required: true,
    enum: ['Explain', 'Summary', 'Quiz', 'Flashcards']
  },
  question: {
    type: String,
    required: true,
    trim: true
  },
  answer: {
    type: String,
    required: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

export default mongoose.model('Note', noteSchema);
