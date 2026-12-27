// On shutdown the web server stops listening and then closes idle connections. Node counts one as idle
// as soon as the answer has been handed over, even while most of it still has to be sent, so every
// running download of a match file was cut. Here each connection first sends what it has, and then
// closes, so a proxy that kept it open sends its next request to the new server.
// end() rather than destroy, also where Node itself would destroy, and without its idle timer: the
// process may only stop once the other side has received everything.
import { subscribe } from "node:diagnostics_channel"
import { Server, type ServerResponse } from "node:http"
import type { Socket } from "node:net"

const latest = new Map<Socket, ServerResponse>() // every open connection with its last response
let closing = false

function closeAfter(socket: Socket, response: ServerResponse) {
  const end = () => void socket.setTimeout(0).end()
  socket.destroySoon = end
  if (response.writableFinished) return end()
  if (!response.headersSent) response.shouldKeepAlive = false // sends "Connection: close"
  response.once("finish", end)
}

export default function letDownloadsFinish() {
  subscribe("http.server.request.start", (message) => {
    const { socket, response } = message as { socket: Socket; response: ServerResponse }
    if (!latest.has(socket)) socket.once("close", () => latest.delete(socket))
    latest.set(socket, response)
    if (closing) closeAfter(socket, response)
  })
  Server.prototype.closeIdleConnections = () => {
    closing = true
    for (const [socket, response] of latest) closeAfter(socket, response)
  }
}
