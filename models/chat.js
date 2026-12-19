import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema({
  role: {
    type: String,
    required: true,
    enum: ['user', 'assistant']
  },
  mode: {
    type: String,
    default: 'Explain'
  },
  attachmentName: {
    type: String,
    default: ''
  },
  content: {
    type: String,
    required: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

const chatSchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: true,
      index: true
    },
    title: {
      type: String,
      required: true,
      trim: true
    },
    mode: {
      type: String,
      default: 'Explain'
    },
    pdfName: {
      type: String,
      default: ''
    },
    pdfText: {
      type: String,
      default: ''
    },
    messages: [messageSchema]
  },
  { timestamps: true }
);

export default mongoose.model('Chat', chatSchema);