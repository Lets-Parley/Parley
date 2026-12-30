import { useState } from "react";
import { Controls, ReactFlow, type AriaLabelConfig, type FitViewOptions } from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import "./BoardRoom.css";
import { Felt } from "../components/Felt";
import type { RoomProps } from "../lib/kinds";
import type { BoardState } from "../lib/socket";
import { createFlow } from "./BoardRoomFlow";
import { Arrow, Note, Section, Shape, Sticker, Text } from "./BoardRoomNodes";

// Outside the component: React Flow rebuilds every node when these change identity.
const nodeTypes = { note: Note, text: Text, shape: Shape, sticker: Sticker, section: Section };
const edgeTypes = { arrow: Arrow };
// Clear of the zoom buttons at the foot of the canvas.
const FIT: FitViewOptions = { padding: { x: "4%", top: "16px", bottom: "72px" }, maxZoom: 1 };
const LABELS: Partial<AriaLabelConfig> = {
  "node.a11yDescription.default": "View only.",
  "edge.a11yDescription.default": "View only.",
  "controls.ariaLabel": "Zoom",
  "controls.zoomIn.ariaLabel": "Zoom in",
  "controls.zoomOut.ariaLabel": "Zoom out",
  "controls.fitView.ariaLabel": "Show the whole board",
};

/** The whiteboard, to look at: nothing on it can be changed from here yet. */
export function BoardRoom({ env, me, seats }: RoomProps) {
  const { elements, frozen } = env.state as unknown as BoardState;
  const [toFlow] = useState(createFlow);
  const { nodes, edges } = toFlow(elements);
  return (
    <section className="board" aria-label="Whiteboard">
      <p className="board-frozen" role="status">
        {frozen && env.endedAt === null && (
          <><strong>This board is frozen.</strong> {env.facilitatorId === me.id ? "Only you can change it." : "Only the facilitator can change it."}</>
        )}
      </p>
      <Felt className="board-felt">
        {seats && <div className="board-seats" role="group" aria-label="People in the room">{seats}</div>}
        <div className="board-canvas">
          {elements.length === 0 ? (
            <div className="board-empty">
              <h2>Nothing on the board yet</h2>
              <p>Notes, shapes and stickers appear here for everyone in the room as they are added.</p>
            </div>
          ) : (
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable={false}
              deleteKeyCode={null}
              zoomOnDoubleClick={false}
              minZoom={0.05}
              maxZoom={2.5}
              fitView
              fitViewOptions={FIT}
              defaultMarkerColor={null}
              ariaLabelConfig={LABELS}
            >
              <Controls showInteractive={false} fitViewOptions={FIT} />
            </ReactFlow>
          )}
        </div>
      </Felt>
    </section>
  );
}
