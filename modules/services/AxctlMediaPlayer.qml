pragma ComponentBehavior: Bound

import QtQuick

QtObject {
    id: root

    required property string playerName
    required property var controller
    property var values: ({})
    property var versions: ({})
    property real positionSample: 0
    property var pendingPlayback: null
    property Timer playbackTimeout: Timer {
        interval: 5000
        running: root.playbackPending
        onTriggered: root.controller.recoverPlayback(root)
    }

    readonly property string dbusName: controller.busPrefix + playerName
    readonly property string identity: values.Identity || playerName
    readonly property string desktopEntry: values.DesktopEntry ?? ""
    readonly property var metadata: values.Metadata ?? ({})
    readonly property string trackId: metadata["mpris:trackid"] || ""
    readonly property string trackTitle: metadata["xesam:title"] || ""
    readonly property string trackAlbum: metadata["xesam:album"] || ""
    readonly property string trackArtist: Array.isArray(metadata["xesam:artist"])
        ? metadata["xesam:artist"].join(", ") : (metadata["xesam:artist"] || "")
    readonly property string trackArtUrl: metadata["mpris:artUrl"] || ""
    readonly property real length: Math.max(0, Number(metadata["mpris:length"]) / 1000000 || 0)
    readonly property real position: length > 0 ? Math.min(positionSample, length) : positionSample
    readonly property string status: values.PlaybackStatus ?? ""
    readonly property bool isPlaying: status === "Playing"
    readonly property bool canControl: values.CanControl === true
    readonly property bool canPlay: canControl && values.CanPlay === true
    readonly property bool canPause: canControl && values.CanPause === true
    readonly property bool playbackPending: pendingPlayback !== null
    readonly property bool canTogglePlaying: controller.playbackRequestsAvailable && !playbackPending
        && (isPlaying ? canPause : (status === "Paused" || status === "Stopped") && canPlay)
    readonly property bool canGoPrevious: canControl && values.CanGoPrevious === true
    readonly property bool canGoNext: canControl && values.CanGoNext === true
    readonly property bool canSeek: canControl && values.CanSeek === true
    readonly property bool volumeSupported: typeof values.Volume === "number"
    readonly property real volume: values.Volume ?? 0
    readonly property bool loopSupported: ["None", "Track", "Playlist"].includes(values.LoopStatus)
    readonly property string loopState: loopSupported ? values.LoopStatus : "None"
    readonly property bool shuffleSupported: typeof values.Shuffle === "boolean"
    readonly property bool shuffle: values.Shuffle ?? false

    function advance(key) {
        const serial = (versions[key] ?? 0) + 1;
        versions[key] = serial;
        return serial;
    }

    function setPositionSample(seconds) {
        if (Number.isFinite(seconds)) positionSample = Math.max(0, seconds);
    }

    function play() { if (canPlay) controller.control(root, "Play", undefined, "Status"); }
    function pause() { if (canPause) controller.control(root, "Pause", undefined, "Status"); }
    function togglePlaying() { controller.requestPlaybackToggle(root); }
    function previous() { if (canGoPrevious) controller.control(root, "Previous"); }
    function next() { if (canGoNext) controller.control(root, "Next"); }

    function seek(seconds) {
        if (!canSeek || !Number.isFinite(seconds)) return;
        const clamped = Math.max(0, length > 0 ? Math.min(length, seconds) : seconds);
        controller.control(root, "Position", String(clamped));
    }

    function setLoopState(value) {
        if (canControl && loopSupported && ["None", "Track", "Playlist"].includes(value))
            controller.control(root, "Loop", value, "Loop");
    }

    function setShuffle(value) {
        if (canControl && shuffleSupported)
            controller.control(root, "Shuffle", value ? "On" : "Off", "Shuffle");
    }
}
