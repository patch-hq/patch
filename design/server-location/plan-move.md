# Move server: approved plan (planning agent 01M9HDYXCSPSM1GNXA14T9RPRB), with the parent's decisions

The mechanism is as proposed. The target host orchestrates. The steps are Preflight, Prepare (stage the install on the target), Freeze (marker `frozen`, manifest with sha256), Copy (the target pulls ranged chunks over the existing link, verifying and resuming), Commit (root hash match; old marker `handed-over`, drop the relay channel, exit, never restart), Start (rename data.partial; receipt check; marker `arrived`) and Reconnect (counted per host connect event).

Safety rules:
- The old folder is never deleted.
- `patch-server move --reclaim` is the manual way back.
- A frozen folder without a matching receipt refuses to start.
- Service managers don't restart a handed-over server.
- Before commit, any failure or Cancel unfreezes the old server in place.

Decisions:
1. Slice: relayed servers only. A server reached by address is refused with the reason, shown on the Move screen.
2. The step order on the progress screen is Install the server, Stop the server, Copy the data folder, Start it, Reconnect hosts. Add Cancel before commit. The done screen shows hosts reconnected (counted). Devices aren't counted.
3. "Another device" IS in this slice, as the agent's recommended route: show the existing host join command (not `--pair`) and wait on the existing join events until that machine appears as a host, then continue on the same path as an existing host. The mockup move-new.html shows the command and "Waiting for it to connect".
4. The host-endpoint frame (dial through the relay from now on) is in this slice.
5. Relay limits: chunks sized under the relay's message cap. Above a size threshold, the Move screen shows the size before you confirm. No direct-LAN path for now.
6. Older hosts report no move capability, and the move is refused for them with the reason.
