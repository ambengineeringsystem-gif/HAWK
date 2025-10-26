// Viewer (caller) - creates offer and shows remote stream using Firebase Realtime Database for signaling
// IMPORTANT: Paste your Firebase config into `firebaseConfig` (see README)

import { initializeApp } from "https://www.gstatic.com/firebasejs/9.22.2/firebase-app.js";
import {
  getDatabase,
  ref,
  set,
  push,
  onValue,
  onChildAdded,
  remove,
} from "https://www.gstatic.com/firebasejs/9.22.2/firebase-database.js";

// ======= FIREBASE CONFIG (embed, localStorage or paste at runtime) =======
// You can either: 1) paste your config directly into the `embeddedConfig` object below,
// 2) store it in localStorage under key 'firebaseConfig' (the UI will offer to save it),
// or 3) paste the config when prompted on page load.
const embeddedConfig = {
  apiKey: "AIzaSyB7KNURIlPW2S2J_aJdoX3c4L6BR5gma0g",
  authDomain: "secu-18771.firebaseapp.com",
  databaseURL: "https://secu-18771-default-rtdb.firebaseio.com",
  projectId: "secu-18771",
  storageBucket: "secu-18771.firebasestorage.app",
  messagingSenderId: "119665330735",
  appId: "1:119665330735:web:52bdea3a4a8aac362114da",
  measurementId: "G-GJMJJT9636"
};

function obtainFirebaseConfig() {
  // 1) use embedded if filled
  if (embeddedConfig && embeddedConfig.apiKey) return embeddedConfig;

  // 2) try localStorage
  try {
    const stored = localStorage.getItem('firebaseConfig');
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed && parsed.apiKey) return parsed;
    }
  } catch (e) {
    console.warn('Error reading firebaseConfig from localStorage', e);
  }

  // 3) prompt user to paste config JSON
  try {
    const raw = prompt('Firebase config not found. Paste Firebase config JSON (from Firebase console).\nExample: {"apiKey":"...","authDomain":"...","databaseURL":"https://...","projectId":"..."}');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.apiKey) {
        try { localStorage.setItem('firebaseConfig', JSON.stringify(parsed)); } catch (e) {}
        return parsed;
      }
      alert('Parsed JSON does not contain `apiKey`. Please paste a full Firebase config object.');
    }
  } catch (e) {
    alert('Invalid JSON pasted. Please try again.');
  }

  return {};
}

const firebaseConfig = obtainFirebaseConfig();

if (!firebaseConfig || !firebaseConfig.apiKey) {
  console.warn('Firebase config is empty. Provide it via the embeddedConfig, localStorage, or paste it when prompted.');
}

let app, db;
if (firebaseConfig && firebaseConfig.apiKey && (firebaseConfig.databaseURL || firebaseConfig.projectId)) {
  app = initializeApp(firebaseConfig);
  db = getDatabase(app);
} else {
  // Leave app/db undefined; createCall will show a helpful message if called.
  app = null;
  db = null;
}

const createBtn = document.getElementById('createBtn');
const hangupBtn = document.getElementById('hangupBtn');
const callIdField = document.getElementById('callId');
const remoteVideo = document.getElementById('remoteVideo');
const statusEl = document.getElementById('status');
const refreshCamsBtn = document.getElementById('refreshCams');
const cameraListDiv = document.getElementById('cameraList');
const fullscreenBtn = document.getElementById('fullscreenBtn');
const linkedCamsDiv = document.getElementById('linkedCams');

// linked cameras stored in localStorage as array of names
let linkedCams = [];
function loadLinkedCams(){
  try{ const raw = localStorage.getItem('linkedCams'); if(raw) linkedCams = JSON.parse(raw) || []; }catch(e){ linkedCams = []; }
}
function saveLinkedCams(){ try{ localStorage.setItem('linkedCams', JSON.stringify(linkedCams)); }catch(e){} }
function renderLinkedCams(){
  if(!linkedCamsDiv) return;
  linkedCamsDiv.innerHTML = '';
  if(linkedCams.length === 0){ linkedCamsDiv.textContent = '(none)'; return; }
  linkedCams.forEach(name => {
    const d = document.createElement('div');
    d.style.marginBottom = '8px';
    const lbl = document.createElement('span'); lbl.textContent = name; lbl.style.marginRight = '8px'; d.appendChild(lbl);
    const vbtn = document.createElement('button'); vbtn.textContent = 'View'; vbtn.onclick = ()=> callCamera(name); d.appendChild(vbtn);
    const ubtn = document.createElement('button'); ubtn.textContent = 'Unlink'; ubtn.style.marginLeft='6px'; ubtn.onclick = ()=>{ linkedCams = linkedCams.filter(n=>n!==name); saveLinkedCams(); renderLinkedCams(); }; d.appendChild(ubtn);
    linkedCamsDiv.appendChild(d);
  });
}

loadLinkedCams(); renderLinkedCams();

// Motion overlay elements and current viewing camera name
let currentViewingName = null; // camera name we are currently viewing (for motion overlay)
const motionOverlay = document.getElementById('motionOverlay');
const motionBanner = document.getElementById('motionBanner');
const motionBox = document.getElementById('motionBox');

let pc;
let callId;
let callRef;
let callerCandidatesRef;
let calleeCandidatesRef;
let listeners = [];
let viewerId = localStorage.getItem('viewerId') || null;
if(!viewerId){ viewerId = 'viewer-' + Math.random().toString(36).substr(2,9); localStorage.setItem('viewerId', viewerId); }

const servers = { iceServers: [ { urls: 'stun:stun.l.google.com:19302' } ] };

createBtn.onclick = createCall;
hangupBtn.onclick = hangUp;
refreshCamsBtn && (refreshCamsBtn.onclick = listCameras);
fullscreenBtn && (fullscreenBtn.onclick = ()=>{
  const wrapper = document.getElementById('videoWrapper') || document.documentElement;
  if(wrapper.requestFullscreen){ wrapper.requestFullscreen(); }
  else if(wrapper.webkitRequestFullscreen){ wrapper.webkitRequestFullscreen(); }
});

// start listing cameras immediately (if db initialized)
setTimeout(()=>{ try{ listCameras(); }catch(e){} }, 500);

function status(msg){ statusEl.textContent = msg; }

async function createCall(){
  createBtn.disabled = true;
  status('Creating peer connection...');

  if(!db){
    status('Firebase not initialized. Please provide a Firebase config (you will be prompted or store it in localStorage under key "firebaseConfig").');
    createBtn.disabled = false;
    return;
  }

  pc = new RTCPeerConnection(servers);

  // show remote stream
  const remoteStream = new MediaStream();
  remoteVideo.srcObject = remoteStream;

  // Ensure viewer requests media from the remote side by adding recvonly transceivers
  try{
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });
  }catch(e){ console.warn('Transceiver add failed (older browser?)', e); }

  pc.ontrack = event => {
    event.streams[0].getTracks().forEach(t => remoteStream.addTrack(t));
  };

  // gather local ICE candidates and push to DB under callerCandidates
  pc.onicecandidate = event => {
    if(!event.candidate) return;
    push(callerCandidatesRef, event.candidate.toJSON());
  };

  // create a random callId
  callId = Math.random().toString(36).substr(2,9);
  callIdField.value = callId;
  callRef = ref(db, 'calls/' + callId);
  callerCandidatesRef = ref(db, 'calls/' + callId + '/callerCandidates');
  calleeCandidatesRef = ref(db, 'calls/' + callId + '/calleeCandidates');

  // create offer
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  // write offer to DB
  await set(ref(db, 'calls/' + callId + '/offer'), pc.localDescription.toJSON());
  status('Offer written to database. Share this Call ID with the cam: ' + callId);

  // listen for answer (apply only once and only when pc is in the expected state)
  const ansListener = onValue(ref(db, 'calls/' + callId + '/answer'), async snap => {
    const val = snap.val();
    if(!val) return;
    try{
      status('Answer received. Applying remote description...');
      // Only apply an answer if we are expecting one (we set a local offer earlier)
      if(pc && pc.signalingState === 'have-local-offer'){
        await pc.setRemoteDescription(val);
        status('Remote description set. Connection should complete soon.');

        // start listening for callee candidates
        const candsListener = onChildAdded(calleeCandidatesRef, snapshot => {
          const cand = snapshot.val();
          if(cand){
            pc.addIceCandidate(cand).catch(e => console.warn('Error adding callee candidate', e));
          }
        });
        listeners.push(candsListener);

        hangupBtn.disabled = false;

        // remove this answer listener; it's no longer needed
        try{ ansListener(); }catch(e){}
      } else {
        console.warn('Answer arrived but PC not in have-local-offer (state=' + (pc?pc.signalingState:'no-pc') + '); skipping');
      }
    }catch(e){
      // If setRemoteDescription fails because of timing/state, ignore to avoid uncaught exceptions
      console.warn('Failed to set remote description for call answer:', e);
    }
  });
  listeners.push(ansListener);
}

// Call a named camera by creating a session at /sessions
async function callCamera(cameraName){
  if(!db){ status('Firebase not initialized.'); return; }
  createBtn.disabled = true;
  status('Creating session to camera: ' + cameraName);

  // mark current viewing camera
  currentViewingName = cameraName;

  pc = new RTCPeerConnection(servers);

  const remoteStream = new MediaStream();
  remoteVideo.srcObject = remoteStream;

  pc.ontrack = event => {
    event.streams[0].getTracks().forEach(t => remoteStream.addTrack(t));
  };

  // Ensure viewer requests media from the remote side by adding recvonly transceivers
  try{
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });
  }catch(e){ console.warn('Transceiver add failed (older browser?)', e); }

  // prepare candidate refs once session created
  const sessionRef = push(ref(db, 'sessions'));
  const sessionId = sessionRef.key;
  const callerCandsRefLocal = ref(db, 'sessions/' + sessionId + '/callerCandidates');
  const calleeCandsRefLocal = ref(db, 'sessions/' + sessionId + '/calleeCandidates');
  callerCandidatesRef = callerCandsRefLocal; calleeCandidatesRef = calleeCandsRefLocal;

  pc.onicecandidate = event => { if(!event.candidate) return; push(callerCandidatesRef, event.candidate.toJSON()); };

  // create offer and write session object with offer
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  await set(sessionRef, { from: viewerId, target: cameraName, offer: pc.localDescription.toJSON(), created: Date.now() });
  callIdField.value = sessionId;
  status('Session created: ' + sessionId + ' — waiting for camera answer...');

  // wait for answer
  const ansListener = onValue(ref(db, 'sessions/' + sessionId + '/answer'), async snap => {
    const val = snap.val();
    if(!val) return;
    try{
      status('Answer received for session ' + sessionId);
      if(pc && pc.signalingState === 'have-local-offer'){
        await pc.setRemoteDescription(val);

        // listen for callee ICE
        const candsListener = onChildAdded(ref(db, 'sessions/' + sessionId + '/calleeCandidates'), snapshot => {
          const cand = snapshot.val(); if(cand) pc.addIceCandidate(cand).catch(e => console.warn('addIce failed', e));
        });
        listeners.push(candsListener);

        hangupBtn.disabled = false;

        // remove this one-time answer listener
        try{ ansListener(); }catch(e){}
      } else {
        console.warn('Session answer arrived but PC not in have-local-offer (state=' + (pc?pc.signalingState:'no-pc') + '); skipping');
      }
    }catch(e){
      console.warn('Failed to set remote description for session answer:', e);
    }
  });
  listeners.push(ansListener);
}

async function hangUp(){
  hangupBtn.disabled = true;
  status('Hanging up and cleaning database entry...');

  // clear current viewing camera
  currentViewingName = null;

  // remove listeners
  listeners.forEach(u => { try{ u(); }catch(e){} });
  listeners = [];

  try{ pc && pc.close(); }catch(e){}
  pc = null;

  // remove database call object
  if(callId){
    await remove(ref(db, 'calls/' + callId));
    status('Call removed from database. Done.');
  } else {
    // maybe this was a session-based call
    const possibleSession = callIdField.value && callIdField.value.trim();
    if(possibleSession){ await remove(ref(db, 'sessions/' + possibleSession)); status('Session removed: ' + possibleSession); }
  }

  createBtn.disabled = false;
  callIdField.value = '';
}

// List registered cameras from /cameras and render clickable buttons
function listCameras(){
  if(!db){ if(cameraListDiv) cameraListDiv.textContent = 'No database connection'; return; }
  cameraListDiv.innerHTML = 'Loading...';
  const camsRef = ref(db, 'cameras');
  // use onValue to keep list live
  const off = onValue(camsRef, snap => {
    const data = snap.val() || {};
    cameraListDiv.innerHTML = '';
    const names = Object.keys(data).sort();
    if(names.length === 0){ cameraListDiv.textContent = '(no registered cameras)'; return; }
    names.forEach(n => {
      const info = data[n];
      const row = document.createElement('div');
      row.style.marginBottom = '8px';
      const nameLabel = document.createElement('span');
      nameLabel.textContent = n + (info && info.online ? ' • online' : ' • offline');
      nameLabel.style.marginRight = '8px';
      row.appendChild(nameLabel);

      const viewBtn = document.createElement('button');
      viewBtn.textContent = 'View';
      viewBtn.onclick = () => { if(info && info.online) { callCamera(n); } else { alert('Camera is offline'); } };
      row.appendChild(viewBtn);

      // show device info if available
      if(info && info.device){
        const di = document.createElement('div'); di.style.fontSize='0.85rem'; di.style.marginLeft='8px'; di.style.color='#444';
        const label = info.device.cameraLabel || info.device.cameraDeviceId || '';
        const platform = info.device.platform || '';
        di.textContent = (label? label + ' — ':'') + platform;
        row.appendChild(di);
      }

      const wakeBtn = document.createElement('button');
      wakeBtn.textContent = 'Wake';
      wakeBtn.style.marginLeft = '6px';
      wakeBtn.onclick = async () => {
        if(!db){ alert('No DB'); return; }
        try{ await set(ref(db, 'cameras/' + n + '/wake'), Date.now()); status('Wake sent to ' + n); }catch(e){ console.warn('wake failed', e); }
      };
      row.appendChild(wakeBtn);

      const wakeAndViewBtn = document.createElement('button');
      wakeAndViewBtn.textContent = 'Wake & View';
      wakeAndViewBtn.style.marginLeft = '6px';
      wakeAndViewBtn.onclick = async () => {
        if(!db){ alert('No DB'); return; }
        try{ await set(ref(db, 'cameras/' + n + '/wake'), Date.now()); status('Wake sent to ' + n + ' — waiting a moment...'); }catch(e){ console.warn('wake failed', e); }
        // give the camera a moment to prompt for permissions and start
        setTimeout(()=>{ callCamera(n); }, 900);
      };
      row.appendChild(wakeAndViewBtn);

      const sleepBtn = document.createElement('button');
      sleepBtn.textContent = 'Sleep';
      sleepBtn.style.marginLeft = '6px';
      sleepBtn.onclick = async () => {
        if(!db){ alert('No DB'); return; }
        try{
          // mark camera as standby (sleep)
          await set(ref(db, 'cameras/' + n), { online: true, standby: true, lastSeen: Date.now() });
          status('Sleep command sent to ' + n);
        }catch(e){ console.warn('sleep failed', e); }
      };
      row.appendChild(sleepBtn);

      const motionBtn = document.createElement('button');
      motionBtn.textContent = (info && info.motionEnabled) ? 'Motion: ON' : 'Motion: OFF';
      motionBtn.style.marginLeft = '6px';
      motionBtn.onclick = async () => {
        if(!db){ alert('No DB'); return; }
        try{
          const newVal = !(info && info.motionEnabled);
          await set(ref(db, 'cameras/' + n + '/motionEnabled'), newVal);
          motionBtn.textContent = newVal ? 'Motion: ON' : 'Motion: OFF';
          status('Motion ' + (newVal ? 'enabled' : 'disabled') + ' for ' + n);
        }catch(e){ console.warn('motion toggle failed', e); }
      };
      row.appendChild(motionBtn);

      // Link/unlink button to pin this camera for quick access
      const linkBtn = document.createElement('button');
      linkBtn.textContent = linkedCams.includes(n) ? 'Unlink' : 'Link';
      linkBtn.style.marginLeft = '6px';
      linkBtn.onclick = async () => {
        if(linkedCams.includes(n)){ linkedCams = linkedCams.filter(x=>x!==n); }
        else { linkedCams.push(n); }
        saveLinkedCams(); renderLinkedCams(); linkBtn.textContent = linkedCams.includes(n) ? 'Unlink' : 'Link';
      };
      row.appendChild(linkBtn);

      // subscribe to motion events for this camera — show overlay if we are currently viewing it
      try{
        const motionRef = ref(db, 'cameras/' + n + '/motion');
        const mOff = onValue(motionRef, snapMotion => {
          const m = snapMotion.val();
          if(!m) return;
          if(currentViewingName === n){
            showMotionOverlay(m.bbox || null);
          }
        });
        listeners.push(mOff);
      }catch(e){ console.warn('motion subscribe failed', e); }

      cameraListDiv.appendChild(row);
    });
  });
  // store so we can remove later
  listeners.push(off);
}

export {};

// Display a transient overlay when motion is detected. bbox is optional normalized rect {x,y,w,h}
function showMotionOverlay(bbox){
  if(!motionOverlay) return;
  try{
    motionOverlay.style.display = 'flex';
    motionBanner.style.display = 'block';
    motionBox.style.display = 'none';
    if(bbox && bbox.x != null){
      const wrapper = document.getElementById('videoWrapper');
      const wr = wrapper.getBoundingClientRect();
      motionBox.style.left = (bbox.x * wr.width) + 'px';
      motionBox.style.top = (bbox.y * wr.height) + 'px';
      motionBox.style.width = (bbox.w * wr.width) + 'px';
      motionBox.style.height = (bbox.h * wr.height) + 'px';
      motionBox.style.display = 'block';
    }
    // auto-hide after 4s
    setTimeout(()=>{ try{ motionOverlay.style.display = 'none'; motionBox.style.display='none'; }catch(e){} }, 4000);
  }catch(e){ console.warn('showMotionOverlay failed', e); }
}
