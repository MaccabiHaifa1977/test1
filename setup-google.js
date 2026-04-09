/**
 * Run this ONCE to authenticate with Google.
 * It will open a browser, ask you to log in, and save a token.json file.
 * After that, your server will use token.json automatically.
 *
 * Usage: node setup-google.js
 */

const { google } = require('googleapis');
const fs = require('fs');
const http = require('http');
const url = require('url');

const SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.modify'
];

const CREDENTIALS_FILE = 'credentials.json';
const TOKEN_FILE = 'token.json';

async function main() {
  if (!fs.existsSync(CREDENTIALS_FILE)) {
    console.error('❌ credentials.json not found in this folder!');
    console.error('   Download it from Google Cloud Console → APIs & Services → Credentials');
    process.exit(1);
  }

  const credentials = JSON.parse(fs.readFileSync(CREDENTIALS_FILE));
  const { client_id, client_secret, redirect_uris } = credentials.installed || credentials.web;

  const oauth2Client = new google.auth.OAuth2(client_id, client_secret, 'http://localhost:3001/callback');

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent'
  });

  console.log('\n✅ Opening browser for Google login...');
  console.log('   If it does not open, paste this URL in your browser:\n');
  console.log(authUrl);
  console.log('');

  // Open browser automatically
  const { exec } = require('child_process');
  const start = process.platform === 'win32' ? 'start' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  exec(`${start} "${authUrl}"`);

  // Listen for the OAuth callback
  await new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const params = new url.URL(req.url, 'http://localhost:3001').searchParams;
      const code = params.get('code');

      if (!code) {
        res.end('No code received. Please try again.');
        return;
      }

      res.end('<h2>✅ Authentication successful! You can close this tab.</h2>');
      server.close();

      try {
        const { tokens } = await oauth2Client.getToken(code);
        fs.writeFileSync(TOKEN_FILE, JSON.stringify(tokens, null, 2));
        console.log('✅ token.json saved! You are authenticated with Google.');
        console.log('   Now start your server: npm start');
        resolve();
      } catch (err) {
        console.error('❌ Error getting token:', err.message);
        reject(err);
      }
    });

    server.listen(3001, () => {
      console.log('Waiting for Google login...');
    });
  });
}

main().catch(console.error);
