import QtQuick
import QtQuick.Layouts
import qs.modules.theme
import qs.modules.components
import qs.config

Item {
    id: root

    Layout.fillHeight: true

    required property var player

    readonly property bool isPlaying: player?.isPlaying ?? false
    readonly property real length: player?.length ?? 0
    readonly property real progress: length > 0 ? Math.min(1, (player?.position ?? 0) / length) : 0

    onProgressChanged: syncProgress()
    Component.onCompleted: syncProgress()

    function syncProgress() {
        if (!slider.isDragging)
            slider.value = root.progress;
    }

    // Propiedades opcionales para sobrescribir colores
    property color customProgressColor: Styling.srItem("overprimary")
    property color customBackgroundColor: Colors.shadow
    property bool useCustomColors: false

    StyledSlider {
        id: slider
        anchors.fill: parent

        progressColor: root.useCustomColors ? root.customProgressColor : Styling.srItem("overprimary")
        backgroundColor: root.useCustomColors ? root.customBackgroundColor : Colors.shadow
        wavy: true // Always use CarouselProgress logic
        playing: root.isPlaying // Control animation state via playing property
        wavyAmplitude: root.isPlaying ? 1 : 0.0
        wavyFrequency: root.isPlaying ? 8 : 0
        heightMultiplier: root.player ? 8 : 4
        smoothDrag: true
        scroll: false
        tooltip: false
        updateOnRelease: true

        onValueChanged: {
            if (isDragging && root.player?.canSeek && root.length > 0)
                root.player.seek(value * root.length);
        }
        onIsDraggingChanged: {
            if (!isDragging)
                root.syncProgress();
        }
    }
}
