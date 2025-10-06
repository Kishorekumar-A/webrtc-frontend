const localVideo = document.getElementById('localVideo');
const remoteVideo = document.getElementById('remoteVideo');
const dialButton = document.getElementById('dialButton');
const readyToAcceptButton = document.getElementById('readyToAcceptButton');
const hangupButton = document.getElementById('hangupButton');
const messagesDiv = document.getElementById('messages');

let localStream;
let peerConnection;
const CALL_ID = '9345'; // Hardcoded call ID
let isCaller = false; // Determined by which page is loaded
let ws; // WebSocket object

// Configuration for STUN servers
const iceServers = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        // Consider adding TURN servers for more robust connectivity,
        // but they require a server setup (usually paid).
    ]
};

// --- Message Display Function ---
function displayMessage(message, type = 'info') {
    const p = document.createElement('p');
    p.textContent = message;
    p.className = type;
    messagesDiv.prepend(p);
    while (messagesDiv.children.length > 5) {
        messagesDiv.removeChild(messagesDiv.lastChild);
    }
}

// --- WebSocket Signaling Functions ---
function connectWebSocket() {
    const serverUrl = 'ws://localhost:8080'; // Change to wss://your.server.com when deployed
    ws = new WebSocket(serverUrl);

    ws.onopen = () => {
        displayMessage('Connected to signaling server.', 'success');
        ws.send(JSON.stringify({ type: 'join', roomId: CALL_ID }));
        displayMessage(`Attempting to join room ${CALL_ID}...`, 'info');
    };

    ws.onmessage = async event => {
        const data = JSON.parse(event.data);
        console.log('Received signaling message:', data.type);

        switch (data.type) {
            case 'room_ready':
                displayMessage('Room is ready, waiting for caller to dial or for offer.', 'info');
                // The attendee should be listening for offers now. Caller will send offer.
                break;
            case 'peer_joined': // Callee might get this if they joined first
                displayMessage('A peer has joined the room.', 'info');
                break;
            case 'peer_left':
                 displayMessage('Your peer has disconnected.', 'error');
                 hangupCall();
                 break;
            case 'offer':
                if (!isCaller && !peerConnection) { // Only attendee handles offer if no PC exists
                    displayMessage('Received offer from peer. Creating answer...', 'info');
                    await handleOffer(data.sdp);
                }
                break;
            case 'answer':
                if (isCaller && peerConnection && peerConnection.remoteDescription === null) {
                    displayMessage('Received answer from peer.', 'info');
                    await handleAnswer(data.sdp);
                }
                break;
            case 'candidate':
                if (peerConnection) { // Both caller and attendee handle candidates
                    displayMessage('Received ICE candidate from peer.', 'info');
                    await handleCandidate(data.candidate);
                }
                break;
            case 'error':
                displayMessage(`Server error: ${data.message}`, 'error');
                hangupCall();
                break;
            default:
                console.warn('Unknown signaling message type:', data.type);
        }
    };

    ws.onclose = () => {
        displayMessage('Disconnected from signaling server.', 'error');
        hangupCall(); // Ensure cleanup if server connection drops
    };

    ws.onerror = error => {
        displayMessage('WebSocket error: ' + error.message, 'error');
        console.error('WebSocket error:', error);
    };
}

function sendSignalingMessage(message) {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(message));
    } else {
        displayMessage('Not connected to signaling server.', 'error');
    }
}

// --- WebRTC Core Functions ---

// Get local media
async function getLocalMedia() {
    try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        localVideo.srcObject = localStream;
        displayMessage("Local camera and microphone access granted.", "success");
        // Enable relevant buttons based on role
        if (isCaller) {
            dialButton.disabled = false;
        } else {
            readyToAcceptButton.disabled = false;
        }
        connectWebSocket(); // Connect to signaling server once media is ready
    } catch (error) {
        displayMessage(`Error accessing media: ${error.name} - ${error.message}. Please allow camera/mic.`, "error");
        console.error('Error accessing media:', error);
        // Disable buttons if media access fails
        if (isCaller && dialButton) dialButton.disabled = true;
        if (!isCaller && readyToAcceptButton) readyToAcceptButton.disabled = true;
    }
}

// Create Peer Connection
function createPeerConnection() {
    peerConnection = new RTCPeerConnection(iceServers);

    localStream.getTracks().forEach(track => {
        peerConnection.addTrack(track, localStream);
    });

    peerConnection.ontrack = (event) => {
        if (remoteVideo.srcObject !== event.streams[0]) {
            remoteVideo.srcObject = event.streams[0];
            displayMessage("Remote stream connected!", "success");
        }
    };

    peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
            sendSignalingMessage({ type: 'candidate', candidate: event.candidate });
            displayMessage('Sent an ICE candidate.', 'info');
        }
    };

    peerConnection.onconnectionstatechange = () => {
        displayMessage(`Connection state: ${peerConnection.connectionState}`);
        if (peerConnection.connectionState === 'connected') {
            hangupButton.disabled = false;
            if (dialButton) dialButton.disabled = true;
            if (readyToAcceptButton) readyToAcceptButton.disabled = true;
            displayMessage("WebRTC connection established!", "success");
        } else if (['disconnected', 'failed', 'closed'].includes(peerConnection.connectionState)) {
            if (peerConnection && peerConnection.connectionState !== 'closed') {
                hangupCall();
            }
            displayMessage("WebRTC connection disconnected, failed, or closed.", "error");
        }
    };

    peerConnection.oniceconnectionstatechange = () => {
        displayMessage(`ICE connection state: ${peerConnection.iceConnectionState}`);
    };
}

// ---------------- DIALER (Caller) Logic ----------------
async function dialCall() {
    if (!localStream) {
        displayMessage("Please allow camera/mic access first.", "error");
        return;
    }
    if (!ws || ws.readyState !== WebSocket.OPEN) {
        displayMessage("Not connected to signaling server. Please refresh or check server.", 'error');
        return;
    }

    displayMessage(`Initiating call to ID: ${CALL_ID}...`, 'info');
    createPeerConnection();

    try {
        const offer = await peerConnection.createOffer();
        await peerConnection.setLocalDescription(offer);
        sendSignalingMessage({ type: 'offer', sdp: peerConnection.localDescription });
        displayMessage("Generated offer and sent to signaling server.", 'info');

        dialButton.disabled = true;
        hangupButton.disabled = false;
    } catch (error) {
        displayMessage("Error creating offer: " + error, "error");
        console.error('Error creating offer:', error);
        hangupCall();
    }
}

// ---------------- RECEIVER (Attendee) Logic ----------------
async function readyToAccept() {
    if (!localStream) {
        displayMessage("Please allow camera/mic access first.", "error");
        return;
    }
    if (!ws || ws.readyState !== WebSocket.OPEN) {
        displayMessage("Not connected to signaling server. Please refresh or check server.", 'error');
        return;
    }

    displayMessage(`Waiting for an incoming call (offer) for ID: ${CALL_ID}...`, 'warning');
    // Attendee waits for the offer, the `ws.onmessage` handler will call `handleOffer`
    readyToAcceptButton.disabled = true;
}

// Handler for receiving an offer
async function handleOffer(sdp) {
    if (!peerConnection) {
        createPeerConnection(); // Create PC if not already done
    }
    await peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);
    sendSignalingMessage({ type: 'answer', sdp: peerConnection.localDescription });
    displayMessage("Generated answer and sent to signaling server.", 'info');
    hangupButton.disabled = false;
}

// Handler for receiving an answer
async function handleAnswer(sdp) {
    await peerConnection.setRemoteDescription(new RTCSessionDescription(sdp));
    displayMessage("Received and set remote answer.", 'info');
}

// Handler for receiving ICE candidate
async function handleCandidate(candidate) {
    try {
        await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        displayMessage("Added remote ICE candidate.", 'info');
    } catch (e) {
        console.error('Error adding received ICE candidate:', e);
        displayMessage("Error adding remote ICE candidate.", "error");
    }
}

// ---------------- HANGUP Logic ----------------
function hangupCall() {
    if (ws) {
        ws.close(); // Close WebSocket connection
        ws = null;
    }

    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }
    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }
    localVideo.srcObject = null;
    remoteVideo.srcObject = null;

    // Reset button states based on role
    if (dialButton) {
        dialButton.disabled = false;
    }
    if (readyToAcceptButton) {
        readyToAcceptButton.disabled = false;
    }
    hangupButton.disabled = true;
    messagesDiv.innerHTML = '';
    displayMessage("Call ended.", "info");
}

// ---------------- Initialization ----------------

// Determine if this page is the caller or attendee
if (document.getElementById('dialButton')) {
    isCaller = true;
    displayMessage("This is the Caller page. Click 'Dial Call' to start.", 'info');
} else if (document.getElementById('readyToAcceptButton')) {
    isCaller = false;
    displayMessage("This is the Attendee page. Click 'Ready to Accept Call' to wait for a call.", 'info');
} else {
    displayMessage("Error: Could not determine page role (caller/attendee).", 'error');
}

// Event Listeners (only attach if the button exists on the page)
if (dialButton) dialButton.addEventListener('click', dialCall);
if (readyToAcceptButton) readyToAcceptButton.addEventListener('click', readyToAccept);
hangupButton.addEventListener('click', hangupCall);

// Initialize by getting local media (and then connect to WebSocket)
getLocalMedia();