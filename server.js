require('dotenv').config();
const express = require('express');
const Anthropic = require('@anthropic-ai/sdk');
const twilio = require('twilio');

const app = express();
app.use(express.urlencoded({ extended: false }));

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Store conversation history per user (WhatsApp number)
const conversations = {};

const SYSTEM_PROMPT = `You are a personal AI assistant on WhatsApp. You are helpful, concise, and friendly.
Keep your responses short and clear — this is a chat interface, not a document editor.
You remember the full conversation history with the user and can refer back to earlier messages.
If the user asks "what did we talk about?" or similar, summarize the conversation so far.
Avoid using heavy markdown (no large headers) — plain text and short bullet points work best on WhatsApp.`;

const MAX_HISTORY = 20; // Keep last 20 messages per user to control token usage

app.post('/webhook', async (req, res) => {
  const incomingMsg = req.body.Body;
  const from = req.body.From; // e.g. "whatsapp:+1234567890"

  console.log(`\n[${new Date().toLocaleTimeString()}] Message from ${from}: ${incomingMsg}`);

  // Initialize conversation history for new users
  if (!conversations[from]) {
    conversations[from] = [];
  }

  // Add user message to history
  conversations[from].push({ role: 'user', content: incomingMsg });

  // Trim history to avoid exceeding token limits
  if (conversations[from].length > MAX_HISTORY) {
    conversations[from] = conversations[from].slice(-MAX_HISTORY);
  }

  try {
    const response = await anthropic.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      messages: conversations[from],
    });

    const reply = response.content[0].text;

    // Add Claude's reply to history
    conversations[from].push({ role: 'assistant', content: reply });

    console.log(`[Claude] ${reply}`);
    console.log(`[Tokens] input: ${response.usage.input_tokens}, output: ${response.usage.output_tokens}`);

    // Send reply back via Twilio TwiML
    const twiml = new twilio.twiml.MessagingResponse();
    twiml.message(reply);
    res.type('text/xml').send(twiml.toString());

  } catch (err) {
    console.error('[Error]', err.message);
    const twiml = new twilio.twiml.MessagingResponse();
    twiml.message('Sorry, something went wrong. Please try again.');
    res.type('text/xml').send(twiml.toString());
  }
});

// Endpoint to clear conversation history for a user (optional)
app.post('/reset', (req, res) => {
  const from = req.body.From;
  if (from && conversations[from]) {
    delete conversations[from];
    console.log(`[Reset] Cleared history for ${from}`);
  }
  res.sendStatus(200);
});

app.listen(process.env.PORT || 3000, () => {
  console.log(`WhatsApp AI Assistant running on port ${process.env.PORT || 3000}`);
});
