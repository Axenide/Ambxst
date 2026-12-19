pragma ComponentBehavior: Bound

import QtQuick

QtObject {
    id: root

    required property string playerName
    required property var controller
    property var details: null
    property var values: ({})
    property var versions: ({})
    property real positionSample: 0

    readonly property string dbusName: controller.busPrefix + playerName
    readonly property string identity: details?.identity || playerName
    readonly property string desktopEntry: details?.desktopEntry ?? ""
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
    readonly property bool canControl: values.CanControl ?? details?.canControl ?? true
    readonly property bool canPlay: canControl && (values.CanPlay ?? details?.canPlay ?? true)
    readonly property bool canPause: canControl && (values.CanPause ?? details?.canPause ?? true)
    readonly property bool canTogglePlaying: isPlaying ? canPause : canPlay
    readonly property bool canGoPrevious: canControl && (values.CanGoPrevious ?? details?.canGoPrevious ?? true)
    readonly property bool canGoNext: canControl && (values.CanGoNext ?? details?.canGoNext ?? true)
    readonly property bool canSeek: canControl && (values.CanSeek ?? details?.canSeek
        ?? (trackId.startsWith("/") && trackId !== "/org/mpris/MediaPlayer2/TrackList/NoTrack"))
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
    function togglePlaying() { if (canTogglePlaying) controller.control(root, "PlayPause", undefined, "Status"); }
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
