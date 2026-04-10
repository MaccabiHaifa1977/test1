require('dotenv').config();
const express = require('express');
const twilio = require('twilio');
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');
const FormData = require('form-data');

const app = express();
app.use(express.urlencoded({ extended: false }));

// ─── Persistent Memory ───────────────────────────────────────────────────────

const HISTORY_FILE = path.join(__dirname, 'conversations.json');

function loadConversations() {
  try {
    if (fs.existsSync(HISTORY_FILE)) return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  } catch (err) {}
  return {};
}

function saveConversations(conversations) {
  try { fs.writeFileSync(HISTORY_FILE, JSON.stringify(conversations, null, 2)); } catch (err) {}
}

const conversations = loadConversations();
console.log(`[Memory] Loaded history for ${Object.keys(conversations).length} user(s)`);

// ─── Google Auth ──────────────────────────────────────────────────────────────

function getGoogleAuth() {
  try {
    const credentials = JSON.parse(fs.readFileSync('credentials.json'));
    const { client_id, client_secret } = credentials.installed || credentials.web;
    const oauth2Client = new google.auth.OAuth2(client_id, client_secret, 'http://localhost:3001/callback');
    const token = JSON.parse(fs.readFileSync('token.json'));
    oauth2Client.setCredentials(token);
    return oauth2Client;
  } catch (err) {
    console.warn('[Google] Auth not set up:', err.message);
    return null;
  }
}

// ─── Google Calendar ──────────────────────────────────────────────────────────

async function createCalendarEvent({ title, date, time, duration_minutes = 60, description = '' }) {
  const auth = getGoogleAuth();
  if (!auth) return 'Google not connected. Run: node setup-google.js';

  const calendar = google.calendar({ version: 'v3', auth });
  const start = new Date(`${date}T${time}:00`);
  const end = new Date(start.getTime() + duration_minutes * 60000);

  const event = await calendar.events.insert({
    calendarId: 'primary',
    requestBody: {
      summary: title,
      description,
      start: { dateTime: start.toISOString() },
      end: { dateTime: end.toISOString() }
    }
  });

  return `Event "${title}" created for ${date} at ${time}.`;
}

async function listCalendarEvents({ date }) {
  const auth = getGoogleAuth();
  if (!auth) return 'Google not connected. Run: node setup-google.js';

  const calendar = google.calendar({ version: 'v3', auth });
  const dayStart = new Date(`${date}T00:00:00`);
  const dayEnd = new Date(`${date}T23:59:59`);

  const res = await calendar.events.list({
    calendarId: 'primary',
    timeMin: dayStart.toISOString(),
    timeMax: dayEnd.toISOString(),
    singleEvents: true,
    orderBy: 'startTime'
  });

  const events = res.data.items;
  if (!events || events.length === 0) return `No events found for ${date}.`;

  return events.map(e => {
    const start = e.start.dateTime ? new Date(e.start.dateTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'All day';
    return `• ${start} — ${e.summary}`;
  }).join('\n');
}

// ─── Gmail ────────────────────────────────────────────────────────────────────

async function readEmails({ count = 5 }) {
  const auth = getGoogleAuth();
  if (!auth) return 'Google not connected. Run: node setup-google.js';

  const gmail = google.gmail({ version: 'v1', auth });
  const res = await gmail.users.messages.list({ userId: 'me', maxResults: count, q: 'is:unread' });
  const messages = res.data.messages;
  if (!messages || messages.length === 0) return 'No unread emails.';

  const summaries = await Promise.all(messages.slice(0, count).map(async (msg) => {
    const detail = await gmail.users.messages.get({ userId: 'me', id: msg.id, format: 'metadata', metadataHeaders: ['From', 'Subject'] });
    const headers = detail.data.payload.headers;
    const from = headers.find(h => h.name === 'From')?.value || 'Unknown';
    const subject = headers.find(h => h.name === 'Subject')?.value || '(no subject)';
    return `• From: ${from}\n  Subject: ${subject}`;
  }));

  return `Your last ${summaries.length} unread emails:\n\n${summaries.join('\n\n')}`;
}

async function sendEmail({ to, subject, body }) {
  const auth = getGoogleAuth();
  if (!auth) return 'Google not connected. Run: node setup-google.js';

  const gmail = google.gmail({ version: 'v1', auth });
  const raw = Buffer.from(
    `To: ${to}\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}`
  ).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  await gmail.users.messages.send({ userId: 'me', requestBody: { raw } });
  return `Email sent to ${to} with subject "${subject}".`;
}

// ─── Claude Tools Definition ──────────────────────────────────────────────────

const TOOLS = [
  {
    name: 'create_calendar_event',
    description: 'Create a new event in Google Calendar',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Event title' },
        date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
        time: { type: 'string', description: 'Time in HH:MM 24h format' },
        duration_minutes: { type: 'number', description: 'Duration in minutes, default 60' },
        description: { type: 'string', description: 'Optional event description' }
      },
      required: ['title', 'date', 'time']
    }
  },
  {
    name: 'list_calendar_events',
    description: 'List events from Google Calendar for a specific date',
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Date in YYYY-MM-DD format' }
      },
      required: ['date']
    }
  },
  {
    name: 'read_emails',
    description: 'Read latest unread emails from Gmail',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'number', description: 'Number of emails to fetch, default 5' }
      }
    }
  },
  {
    name: 'send_email',
    description: 'Send an email via Gmail',
    input_schema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email address' },
        subject: { type: 'string', description: 'Email subject' },
        body: { type: 'string', description: 'Email body text' }
      },
      required: ['to', 'subject', 'body']
    }
  }
];

// ─── Execute Tool ─────────────────────────────────────────────────────────────

async function executeTool(name, input) {
  console.log(`[Tool] ${name}`, input);
  switch (name) {
    case 'create_calendar_event': return await createCalendarEvent(input);
    case 'list_calendar_events':  return await listCalendarEvents(input);
    case 'read_emails':           return await readEmails(input);
    case 'send_email':            return await sendEmail(input);
    default:                      return 'Unknown tool.';
  }
}

// ─── Voice Transcription (Whisper) ───────────────────────────────────────────

async function transcribeAudio(audioUrl) {
  // Download audio from Twilio (requires Basic Auth)
  const audioResponse = await fetch(audioUrl, {
    headers: {
      'Authorization': 'Basic ' + Buffer.from(
        `${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`
      ).toString('base64')
    }
  });

  if (!audioResponse.ok) throw new Error(`Failed to download audio: ${audioResponse.status}`);

  const audioBuffer = Buffer.from(await audioResponse.arrayBuffer());

  // Send to OpenAI Whisper
  const formData = new FormData();
  formData.append('file', audioBuffer, { filename: 'audio.ogg', contentType: 'audio/ogg' });
  formData.append('model', 'whisper-1');

  const whisperResponse = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
      ...formData.getHeaders()
    },
    body: formData
  });

  const data = await whisperResponse.json();
  if (!data.text) throw new Error('Whisper returned no text: ' + JSON.stringify(data));
  return data.text;
}

// ─── Call Claude (with agentic tool loop) ─────────────────────────────────────

async function callClaude(messages) {
  const today = new Date().toISOString().split('T')[0];

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5',
      max_tokens: 1024,
      system: `You are a personal AI assistant on WhatsApp with access to Google Calendar and Gmail.
Today's date is ${today}.
When the user mentions days like "tomorrow", "next Monday", etc., convert them to YYYY-MM-DD dates.
Keep replies short and WhatsApp-friendly. Avoid heavy markdown.`,
      tools: TOOLS,
      messages
    })
  });

  return await response.json();
}

// ─── Webhook ──────────────────────────────────────────────────────────────────

const MAX_HISTORY = 40;

app.post('/webhook', async (req, res) => {
  const from = req.body.From;
  const numMedia = parseInt(req.body.NumMedia || '0');
  const mediaType = req.body.MediaContentType0 || '';
  let incomingMsg = req.body.Body || '';
  let isVoice = false;

  // Handle voice messages
  if (numMedia > 0 && mediaType.startsWith('audio/')) {
    try {
      console.log(`\n[${new Date().toLocaleTimeString()}] Voice message from ${from}, transcribing...`);
      incomingMsg = await transcribeAudio(req.body.MediaUrl0);
      isVoice = true;
      console.log(`[Transcribed] ${incomingMsg}`);
    } catch (err) {
      console.error('[Whisper Error]', err.message);
      const twiml = new twilio.twiml.MessagingResponse();
      twiml.message('Sorry, I could not transcribe your voice message. Please try again.');
      return res.type('text/xml').send(twiml.toString());
    }
  }

  if (!incomingMsg) {
    const twiml = new twilio.twiml.MessagingResponse();
    twiml.message('I received your message but could not read it. Please send text or a voice note.');
    return res.type('text/xml').send(twiml.toString());
  }

  console.log(`\n[${new Date().toLocaleTimeString()}] From ${from}${isVoice ? ' (voice)' : ''}: ${incomingMsg}`);

  if (!conversations[from]) conversations[from] = [];
  conversations[from].push({ role: 'user', content: incomingMsg });
  if (conversations[from].length > MAX_HISTORY) {
    conversations[from] = conversations[from].slice(-MAX_HISTORY);
  }

  try {
    // Agentic loop: Claude may call tools multiple times before final reply
    const workingMessages = [...conversations[from]];
    let finalReply = '';

    while (true) {
      const data = await callClaude(workingMessages);

      if (data.error) throw new Error(JSON.stringify(data.error));

      if (data.stop_reason === 'tool_use') {
        // Add Claude's response (with tool calls) to working messages
        workingMessages.push({ role: 'assistant', content: data.content });

        // Execute each tool call and collect results
        const toolResults = [];
        for (const block of data.content) {
          if (block.type === 'tool_use') {
            const result = await executeTool(block.name, block.input);
            console.log(`[Tool Result] ${result}`);
            toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: result });
          }
        }

        // Add tool results and loop back to Claude
        workingMessages.push({ role: 'user', content: toolResults });

      } else {
        // Final text response
        const textBlock = data.content.find(b => b.type === 'text');
        finalReply = textBlock ? textBlock.text : 'Done.';
        break;
      }
    }

    conversations[from].push({ role: 'assistant', content: finalReply });
    saveConversations(conversations);

    console.log(`[Claude] ${finalReply}`);

    const twiml = new twilio.twiml.MessagingResponse();
    twiml.message(finalReply);
    res.type('text/xml').send(twiml.toString());

  } catch (err) {
    console.error('[Error]', err.message);
    const twiml = new twilio.twiml.MessagingResponse();
    twiml.message('Error processing your request.');
    res.type('text/xml').send(twiml.toString());
  }
});

app.listen(3000, () => {
  console.log('WhatsApp AI Assistant running on port 3000');
});
