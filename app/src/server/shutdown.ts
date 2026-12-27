// On shutdown the web server stops listening and waits for open requests. Node then also closes
// "idle" connections, and counts one as idle as soon as the answer has been handed over, even while
// most of it still has to be sent: every running download of a match file was cut. Leave them alone.
// Connections that really are idle end after the usual 5 seconds without a request.
import { Server } from "node:http"

export default function letDownloadsFinish() {
  Server.prototype.closeIdleConnections = () => {}
}
