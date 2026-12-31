package com.facetext.android.ui.thread

import android.content.Context
import com.facetext.android.data.model.RtcConfig
import org.webrtc.Camera2Enumerator
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpTransceiver
import org.webrtc.SessionDescription
import org.webrtc.SdpObserver
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoTrack
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * Real video-only WebRTC transport. No audio track/source/capture is ever created.
 * Runtime proof requires a physical/emulated device with camera.
 */
class WebRtcLiveCallTransport(
    private val context: Context,
    private val eglBase: EglBase = EglBase.create(),
) : LiveCallTransport {
    private val factory: PeerConnectionFactory
    @Volatile private var closed = false
    private var pc: PeerConnection? = null
    private var capturer: org.webrtc.CameraVideoCapturer? = null
    private var localVideoTrack: VideoTrack? = null
    private var localSource: org.webrtc.VideoSource? = null
    private var surfaceTextureHelper: SurfaceTextureHelper? = null
    private var iceCandidateHandler: ((candidate: String, sdpMid: String?, sdpMLineIndex: Int?) -> Unit)? = null
    private var remoteVideoTrackHandler: ((track: Any?) -> Unit)? = null

    init {
        val init = PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
            .setEnableInternalTracer(false)
            .createInitializationOptions()
        PeerConnectionFactory.initialize(init)
        factory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .createPeerConnectionFactory()
    }

    override fun bind(localRenderer: Any?, remoteRenderer: Any?) {
        // SurfaceViewRenderer binding is UI-layer work; transport remains video-only.
    }

    override fun setIceCandidateHandler(handler: ((candidate: String, sdpMid: String?, sdpMLineIndex: Int?) -> Unit)?) {
        iceCandidateHandler = handler
    }

    override fun setRemoteVideoTrackHandler(handler: ((track: Any?) -> Unit)?) {
        remoteVideoTrackHandler = handler
    }

    override suspend fun startLocalVideoCapture() {
        if (closed || localVideoTrack != null) return
        val enumerator = Camera2Enumerator(context)
        val device = enumerator.deviceNames.firstOrNull { enumerator.isFrontFacing(it) }
            ?: enumerator.deviceNames.firstOrNull() ?: return
        val capturer = enumerator.createCapturer(device, null) ?: return
        this.capturer = capturer
        val source = factory.createVideoSource(capturer.isScreencast)
        localSource = source
        val helper = SurfaceTextureHelper.create("CaptureThread", eglBase.eglBaseContext)
        surfaceTextureHelper = helper
        capturer.initialize(helper, context, source.capturerObserver)
        capturer.startCapture(720, 1280, 30)
        val track = factory.createVideoTrack("video0", source)
        track.setEnabled(true)
        localVideoTrack = track
        pc?.addTrack(track, listOf("stream0"))
    }

    private fun ensurePc(config: RtcConfig) {
        if (pc != null || closed) return
        val ice = config.iceServers.map { server ->
            val b = PeerConnection.IceServer.builder(server.urls)
            server.username?.let { b.setUsername(it) }
            server.credential?.let { b.setPassword(it) }
            b.createIceServer()
        }
        val rtcConfig = PeerConnection.RTCConfiguration(ice).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }
        pc = factory.createPeerConnection(rtcConfig, object : PeerConnection.Observer {
            override fun onIceCandidate(candidate: IceCandidate) {
                iceCandidateHandler?.invoke(candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex)
            }
            override fun onTrack(transceiver: RtpTransceiver?) {
                val track = transceiver?.receiver?.track()
                if (track is VideoTrack) {
                    runCatching { remoteVideoTrackHandler?.invoke(track) }
                }
            }
            override fun onSignalingChange(p0: PeerConnection.SignalingState?) {}
            override fun onIceConnectionChange(p0: PeerConnection.IceConnectionState?) {}
            override fun onIceConnectionReceivingChange(p0: Boolean) {}
            override fun onIceGatheringChange(p0: PeerConnection.IceGatheringState?) {}
            override fun onIceCandidatesRemoved(p0: Array<out IceCandidate>?) {}
            override fun onAddStream(p0: org.webrtc.MediaStream?) {}
            override fun onRemoveStream(p0: org.webrtc.MediaStream?) {}
            override fun onDataChannel(p0: org.webrtc.DataChannel?) {}
            override fun onRenegotiationNeeded() {}
            override fun onAddTrack(p0: org.webrtc.RtpReceiver?, p1: Array<out org.webrtc.MediaStream>?) {
                val track = p0?.track()
                if (track is VideoTrack) {
                    runCatching { remoteVideoTrackHandler?.invoke(track) }
                }
            }
        })
        localVideoTrack?.let { pc?.addTrack(it, listOf("stream0")) }
    }

    override suspend fun createOffer(rtcConfig: RtcConfig): String {
        ensurePc(rtcConfig)
        val conn = pc ?: error("pc")
        val constraints = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveVideo", "true"))
            // No audio offer.
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", "false"))
        }
        val offer = conn.createSessionDescriptionAwait(constraints, create = true)
        conn.setLocalDescriptionAwait(offer)
        return offer.description
    }

    override suspend fun acceptOffer(rtcConfig: RtcConfig, remoteSdp: String): String {
        ensurePc(rtcConfig)
        val conn = pc ?: error("pc")
        conn.setRemoteDescriptionAwait(SessionDescription(SessionDescription.Type.OFFER, remoteSdp))
        val constraints = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveVideo", "true"))
            mandatory.add(MediaConstraints.KeyValuePair("OfferToReceiveAudio", "false"))
        }
        val answer = conn.createSessionDescriptionAwait(constraints, create = false)
        conn.setLocalDescriptionAwait(answer)
        return answer.description
    }

    override suspend fun acceptAnswer(remoteSdp: String) {
        pc?.setRemoteDescriptionAwait(SessionDescription(SessionDescription.Type.ANSWER, remoteSdp))
    }

    override suspend fun addIceCandidate(candidate: String, sdpMid: String?, sdpMLineIndex: Int?) {
        pc?.addIceCandidate(IceCandidate(sdpMid, sdpMLineIndex ?: 0, candidate))
    }

    override fun close() {
        if (closed) return
        closed = true
        iceCandidateHandler = null
        remoteVideoTrackHandler = null
        runCatching { capturer?.stopCapture() }
        runCatching { capturer?.dispose() }
        capturer = null
        runCatching { surfaceTextureHelper?.dispose() }
        surfaceTextureHelper = null
        runCatching { localVideoTrack?.dispose() }
        localVideoTrack = null
        runCatching { localSource?.dispose() }
        localSource = null
        runCatching { pc?.close() }
        runCatching { pc?.dispose() }
        pc = null
        runCatching { factory.dispose() }
        runCatching { eglBase.release() }
    }
}

private suspend fun PeerConnection.createSessionDescriptionAwait(constraints: MediaConstraints, create: Boolean): SessionDescription =
    suspendCancellableCoroutine { cont ->
        val obs = object : SdpObserver {
            override fun onCreateSuccess(sdp: SessionDescription) { if (cont.isActive) cont.resume(sdp) }
            override fun onSetSuccess() {}
            override fun onCreateFailure(error: String) { if (cont.isActive) cont.resumeWithException(IllegalStateException(error)) }
            override fun onSetFailure(error: String) { if (cont.isActive) cont.resumeWithException(IllegalStateException(error)) }
        }
        if (create) createOffer(obs, constraints) else createAnswer(obs, constraints)
    }

private suspend fun PeerConnection.setLocalDescriptionAwait(sdp: SessionDescription) =
    suspendCancellableCoroutine<Unit> { cont ->
        setLocalDescription(object : SdpObserver {
            override fun onCreateSuccess(p0: SessionDescription?) {}
            override fun onSetSuccess() { if (cont.isActive) cont.resume(Unit) }
            override fun onCreateFailure(error: String) { if (cont.isActive) cont.resumeWithException(IllegalStateException(error)) }
            override fun onSetFailure(error: String) { if (cont.isActive) cont.resumeWithException(IllegalStateException(error)) }
        }, sdp)
    }

private suspend fun PeerConnection.setRemoteDescriptionAwait(sdp: SessionDescription) =
    suspendCancellableCoroutine<Unit> { cont ->
        setRemoteDescription(object : SdpObserver {
            override fun onCreateSuccess(p0: SessionDescription?) {}
            override fun onSetSuccess() { if (cont.isActive) cont.resume(Unit) }
            override fun onCreateFailure(error: String) { if (cont.isActive) cont.resumeWithException(IllegalStateException(error)) }
            override fun onSetFailure(error: String) { if (cont.isActive) cont.resumeWithException(IllegalStateException(error)) }
        }, sdp)
    }
