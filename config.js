import 'dotenv/config';
import fs from 'node:fs';
const mode = process.env.TRACK_MODE || 'demo';
if (!['demo','firebase'].includes(mode)) throw Error('TRACK_MODE must be demo or firebase');
export const demo = mode === 'demo';
export const firebaseConfig = {};
if (!demo) {
  const file = new URL('./firebase-applet-config.json',import.meta.url);
  if (!fs.existsSync(file)) throw Error('Create firebase-applet-config.json from the example first.');
  const cfg = JSON.parse(fs.readFileSync(file,'utf8'));
  for (const k of ['apiKey','authDomain','projectId','appId']) {
    if (!cfg[k]) throw Error('Missing Firebase web config: '+k);
    firebaseConfig[k] = cfg[k];
  }
  firebaseConfig.firestoreDatabaseId = cfg.firestoreDatabaseId || '(default)';
  if ((process.env.SESSION_SECRET || '').trim().length < 32) throw Error('Set a private SESSION_SECRET of at least 32 characters.');
}
