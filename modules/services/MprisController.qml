pragma Singleton
pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import qs.config

Singleton {
    id: root

    readonly property string busPrefix: "org.mpris.MediaPlayer2."
    readonly property var filteredPlayers: players.filter(player =>
        Config.bar.enableFirefoxPlayer || !player.dbusName.toLowerCase().includes("firefox"))
    readonly property var activePlayer: filteredPlayers.find(player => player.playerName === selectedName)
        ?? filteredPlayers.find(player => player.isPlaying) ?? filteredPlayers[0] ?? null

    readonly property bool isPlaying: activePlayer?.isPlaying ?? false
    readonly property bool canTogglePlaying: activePlayer?.canTogglePlaying ?? false
    readonly property bool playbackRequestsAvailable: available && BackendService.socketAvailable
    readonly property bool canGoPrevious: activePlayer?.canGoPrevious ?? false
    readonly property bool canGoNext: activePlayer?.canGoNext ?? false
    readonly property bool canChangeVolume: (activePlayer?.volumeSupported ?? false) && activePlayer.canControl
    readonly property bool loopSupported: (activePlayer?.loopSupported ?? false) && activePlayer.canControl
    readonly property string loopState: activePlayer?.loopState ?? "None"
    readonly property bool shuffleSupported: (activePlayer?.shuffleSupported ?? false) && activePlayer.canControl
    readonly property bool hasShuffle: activePlayer?.shuffle ?? false

    property var players: []
    property string selectedName: ""
    property bool selectionLoaded: false
    property int generation: 0
    property bool available: false
    property var listChanges: null
    property int positionRequest: 0
    property bool positionPending: false
    property bool positionNeeded: false
    readonly property var propertiesByMethod: ({
        Metadata: "Metadata", Status: "PlaybackStatus", Volume: "Volume",
        Loop: "LoopStatus", Shuffle: "Shuffle", Position: "Position"
    })
    readonly property var infoFields: ({
        Identity: "identity", DesktopEntry: "desktopEntry", CanControl: "canControl",
        CanPlay: "canPlay", CanPause: "canPause", CanGoNext: "canGoNext",
        CanGoPrevious: "canGoPrevious", CanSeek: "canSeek"
    })

    Component {
        id: playerFactory
        AxctlMediaPlayer { controller: root }
    }

    function shortName(name) {
        if (typeof name !== "string") return "";
        return name.startsWith(busPrefix) ? name.slice(busPrefix.length) : name;
    }

    function loadSelection() {
        if (!StateService.initialized) return;
        if (selectionLoaded)
            persistSelection();
        else
            selectedName = shortName(StateService.get("lastPlayerDbusName", ""));
        selectionLoaded = true;
    }

    function persistSelection() {
        if (StateService.initialized)
            StateService.set("lastPlayerDbusName", selectedName ? busPrefix + selectedName : "");
    }

    function setActivePlayer(player) {
        if (player && !filteredPlayers.includes(player)) return;
        selectionLoaded = true;
        selectedName = player?.playerName ?? "";
        persistSelection();
    }

    function cyclePlayer(direction) {
        const list = filteredPlayers;
        if (!list.length) return;
        const index = list.indexOf(activePlayer);
        setActivePlayer(list[(index + (direction > 0 ? 1 : -1) + list.length) % list.length]);
    }

    function togglePlaying() { activePlayer?.togglePlaying(); }
    function previous() { activePlayer?.previous(); }
    function next() { activePlayer?.next(); }
    function setLoopState(value) { activePlayer?.setLoopState(value); }
    function setShuffle(value) { activePlayer?.setShuffle(value); }

    function findPlayer(name) {
        return players.find(player => player.playerName === name) ?? null;
    }

    function decodeInfo(info, name, keys) {
        const changed = {};
        if (info?.player !== name) return changed;
        for (const key of keys) {
            const value = info[infoFields[key]];
            const expectedType = key.startsWith("Can") ? "boolean" : "string";
            changed[key] = typeof value === expectedType ? value : undefined;
        }
        return changed;
    }

    function addPlayer(name, info, pending) {
        if (!name || findPlayer(name)) return;
        const player = playerFactory.createObject(root, {playerName: name});
        if (!player) return;
        const changed = Object.assign(decodeInfo(info, name, Object.keys(infoFields)), pending?.changed);
        const invalidated = pending?.invalidated ?? [];
        for (const key of invalidated) delete changed[key];
        applyChanges(player, changed, []);
        players = [...players, player];
        if (info === undefined) refreshInfo(player, Object.keys(infoFields));
        else refreshInfo(player, invalidated.filter(key => key in infoFields));
        for (const method of ["Metadata", "Status", "Volume", "Loop", "Shuffle"]) {
            if (!(propertiesByMethod[method] in changed))
                refreshProperty(player, method);
        }
    }

    function removePlayer(name) {
        const player = findPlayer(name);
        if (!player) return;
        players = players.filter(candidate => candidate !== player);
        player.destroy();
    }

    function reset(online) {
        const epoch = ++generation;
        available = online;
        listChanges = online ? Object.create(null) : null;
        positionPending = false;
        positionNeeded = false;
        ++positionRequest;
        positionTimeout.stop();
        const previousPlayers = players;
        players = [];
        for (const player of previousPlayers) player.destroy();
        if (!online) return;

        AxctlBackend.call("Media.Info", {all: true}, (entries, error) => {
            if (epoch !== generation) return;
            const changes = listChanges;
            listChanges = null;
            if (error || !Array.isArray(entries)) return;
            for (const entry of entries) {
                const name = shortName(entry.player);
                if (changes[name] !== false) addPlayer(name, entry.error ? null : (entry.result ?? null), changes[name]);
            }
        });
    }

    function isCurrent(epoch, name, player) {
        return epoch === generation && !!player && findPlayer(name) === player;
    }

    function readExact(player, method, callback, finished) {
        const epoch = generation;
        const name = player.playerName;
        AxctlBackend.call("Media." + method, {player: name, all: true}, (entries, error) => {
            if (isCurrent(epoch, name, player)) {
                const entry = !error && Array.isArray(entries) ? entries.find(item => item.player === name) : null;
                callback(entry && !entry.error ? entry.result : undefined);
            }
            if (finished) finished();
        });
    }

    function refreshProperty(player, method) {
        const key = propertiesByMethod[method];
        const serial = player.advance(key);
        const intent = method === "Status" && player.pendingPlayback?.acknowledged ? player.pendingPlayback : null;
        readExact(player, method, value => {
            if (player.versions[key] !== serial || value === undefined) return;
            if (method === "Status" && !["Playing", "Paused", "Stopped"].includes(value)) return;
            applyChanges(player, {[key]: value}, []);
            confirmPlayback(player, intent, value);
        });
    }

    function refreshInfo(player, keys) {
        if (!keys.length) return;
        const versions = {};
        for (const key of keys) versions[key] = player.advance(key);
        readExact(player, "Info", info => {
            if (info?.player !== player.playerName) return;
            const current = keys.filter(key => player.versions[key] === versions[key]);
            if (current.length) applyChanges(player, decodeInfo(info, player.playerName, current), []);
        });
    }

    function applyChanges(player, changed, invalidated) {
        const previousTrack = player.trackId;
        const previousTitle = player.trackTitle;
        const previousArtist = player.trackArtist;
        const previousAlbum = player.trackAlbum;
        const previousStatus = player.status;
        const patch = Object.assign({}, player.values);
        for (const key of invalidated) {
            player.advance(key);
            if (key in infoFields) delete patch[key];
        }
        for (const key of Object.keys(changed)) {
            player.advance(key);
            if (changed[key] === undefined) delete patch[key];
            else patch[key] = changed[key];
        }
        player.values = patch;
        const trackChanged = previousTrack !== player.trackId || (!player.trackId &&
            (previousTitle !== player.trackTitle || previousArtist !== player.trackArtist || previousAlbum !== player.trackAlbum));
        const hasPosition = typeof changed.Position === "number";
        if (trackChanged || previousStatus !== player.status || hasPosition)
            player.advance("Position");
        if (hasPosition) player.setPositionSample(changed.Position / 1000000);
        else if (trackChanged || (previousStatus !== player.status && player.status === "Stopped"))
            player.setPositionSample(0);
        if (player === activePlayer && (trackChanged || previousStatus !== player.status ||
            invalidated.includes("Position"))) schedulePosition();

        for (const method of Object.keys(propertiesByMethod)) {
            if (method !== "Position" && invalidated.includes(propertiesByMethod[method]) &&
                !(propertiesByMethod[method] in changed)) refreshProperty(player, method);
        }
        refreshInfo(player, invalidated.filter(key => key in infoFields && !(key in changed)));
    }

    function schedulePosition() {
        positionNeeded = activePlayer !== null;
        if (positionNeeded) Qt.callLater(root.refreshPosition);
    }

    function refreshPosition() {
        if (!positionNeeded || positionPending || !activePlayer) return;
        const player = activePlayer;
        const serial = player.versions.Position;
        const request = ++positionRequest;
        positionNeeded = false;
        positionPending = true;
        positionTimeout.restart();
        readExact(player, "Position", value => {
            if (request !== positionRequest) return;
            if (activePlayer === player && player.versions.Position === serial && typeof value === "number")
                player.setPositionSample(value);
        }, () => {
            if (request !== positionRequest) return;
            positionTimeout.stop();
            positionPending = false;
            refreshPosition();
        });
    }

    function control(player, method, value, refresh) {
        const name = player.playerName;
        if (!available || findPlayer(name) !== player) return;
        const epoch = generation;
        const params = {player: name};
        if (value !== undefined) params.value = value;
        if (method === "Position") player.advance("Position");
        AxctlBackend.call("Media." + method, params, (result, error) => {
            if (!isCurrent(epoch, name, player) || error || result !== true) return;
            if (method === "Position") {
                player.advance("Position");
                if (player === activePlayer) schedulePosition();
            } else if (refresh) {
                refreshProperty(player, refresh);
            }
        });
    }

    function requestPlaybackToggle(player) {
        const name = player.playerName;
        if (!player.canTogglePlaying || findPlayer(name) !== player) return;
        const epoch = generation;
        const method = player.isPlaying ? "Pause" : "Play";
        const intent = {target: player.isPlaying ? "Paused" : "Playing", acknowledged: false};
        player.advance("PlaybackStatus");
        player.pendingPlayback = intent;
        AxctlBackend.call("Media." + method, {player: name}, (result, error) => {
            if (!isCurrent(epoch, name, player) || player.pendingPlayback !== intent) return;
            if (error || result !== true) {
                recoverPlayback(player);
                return;
            }
            intent.acknowledged = true;
            refreshProperty(player, "Status");
        });
    }

    function confirmPlayback(player, intent, status) {
        if (intent && player.pendingPlayback === intent && status === intent.target)
            player.pendingPlayback = null;
    }

    function recoverPlayback(player) {
        if (!player.pendingPlayback || findPlayer(player.playerName) !== player) return;
        player.pendingPlayback = null;
        if (playbackRequestsAvailable) refreshProperty(player, "Status");
    }

    function handleEvent(service, data) {
        if (service === "media.ready") { reset(true); return; }
        if (service === "media.unavailable") { reset(false); return; }
        const name = shortName(data?.player);
        if (!available || !name) return;
        if (service === "media.removed") {
            if (listChanges) listChanges[name] = false;
            removePlayer(name);
            return;
        }
        if (service === "media.added") {
            if (listChanges) delete listChanges[name];
            addPlayer(name);
            return;
        }
        const player = findPlayer(name);
        if (service === "media.changed") {
            const changed = data.changed ?? {};
            const invalidated = data.invalidated ?? [];
            if (player) {
                const intent = player.pendingPlayback;
                applyChanges(player, changed, invalidated);
                confirmPlayback(player, intent, changed.PlaybackStatus);
            } else if (listChanges && listChanges[name] !== false) {
                const pending = listChanges[name] ?? {changed: {}, invalidated: []};
                for (const key of invalidated) delete pending.changed[key];
                Object.assign(pending.changed, changed);
                pending.invalidated = [...new Set([...pending.invalidated, ...invalidated])]
                    .filter(key => !(key in changed));
                listChanges[name] = pending;
            }
        } else if (service === "media.seeked" && player && typeof data.position === "number") {
            player.advance("Position");
            player.setPositionSample(data.position);
        }
    }

    onActivePlayerChanged: {
        activePlayer?.advance("Position");
        schedulePosition();
    }

    Connections {
        target: AxctlBackend
        function onEventReceived(service, data) { root.handleEvent(service, data); }
    }

    Connections {
        target: BackendService
        function onSocketAvailableChanged() {
            for (const player of root.players) {
                if (BackendService.socketAvailable)
                    root.refreshProperty(player, "Status");
                else {
                    player.advance("PlaybackStatus");
                    player.pendingPlayback = null;
                }
            }
        }
    }

    Connections {
        target: StateService
        function onInitializedChanged() { root.loadSelection(); }
    }

    Timer {
        interval: 1000
        repeat: true
        running: root.isPlaying
        onTriggered: root.schedulePosition()
    }

    Timer {
        id: positionTimeout
        interval: 7000
        onTriggered: {
            ++root.positionRequest;
            root.positionPending = false;
            root.refreshPosition();
        }
    }

    Component.onCompleted: {
        loadSelection();
        if (!generation && AxctlBackend.mediaReady) reset(true);
    }
}
