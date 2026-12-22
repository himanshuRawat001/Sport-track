import {build} from 'esbuild';
import {resolve} from 'node:path';
import {demo,firebaseConfig} from './config.js';
const alias = {};
if (demo) for (const name of ['app','auth','firestore']) alias['firebase/'+name] = resolve('src/demo/local.js');
await build({
  entryPoints:['src/client/auth.ts'], bundle:true, format:'iife', minify:true,
  outfile:'public/js/firebase-auth.js', alias,
  define:{TRACK_DEMO:JSON.stringify(demo),TRACK_WEB_CONFIG:JSON.stringify(firebaseConfig)}
});
console.log(demo ? 'TRACK demo - local browser data only' : 'TRACK Firebase mode');
