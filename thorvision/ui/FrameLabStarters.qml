import QtQuick

// Starter requests for "Describe your task", ported from
// framelab/agent-bridge/control-ui/starters.js (STARTERS). A starter only prefills text the
// user copies into their agent's chat; nothing here sends, selects a camera or starts anything.
QtObject {
    readonly property var list: [
        {
            label: qsTr("Track the animal"),
            prompt: qsTr("Track the mouse in the arena. Draw its position and its path over the last few seconds on the video, and save its position for every frame so I can analyse it later.")
        },
        {
            label: qsTr("Recognise behaviours"),
            prompt: qsTr("Recognise when the mouse is grooming, rearing, walking or resting. Show the current behaviour on the video and log when each behaviour starts and ends.")
        },
        {
            label: qsTr("Count zone entries"),
            prompt: qsTr("Count how often the mouse enters a zone I describe, for example the left third of the arena. Show the count on the video and log the time of each entry.")
        }
    ]
}
