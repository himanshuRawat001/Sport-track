import assert from 'node:assert/strict';
import {test} from 'node:test';
process.env.TRACK_MODE='demo';
const {createSession}=await import('../controllers/auth/authController.js');
async function session(idToken,portal){
  const response={code:200,status(n){this.code=n;return this},setHeader(){},json(body){this.body=body}};
  await createSession({body:{idToken,portal},headers:{}},response);
  return response;
}
test('student cannot claim administrator access',async()=>{
  assert.equal((await session('demo-student','admin')).code,403);
  assert.equal((await session('demo-student','student')).body.user.role,'student');
});
test('only the designated demo admin has admin rights',async()=>{
  assert.equal((await session('demo-admin','admin')).body.user.role,'admin');
  assert.equal((await session('unknown','admin')).code,401);
});
