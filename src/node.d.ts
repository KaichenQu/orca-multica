// The two Node APIs the worker uses; Orca runs it on Node, the typings ship without @types/node.
declare module 'node:child_process' {
  export function execFile(file: string, args: readonly string[], callback: (error: Error | null) => void): unknown
}
declare const process: { platform: string }
// Tests only: the fake Multica server.
declare module 'node:http' {
  type Req = AsyncIterable<string> & { method?: string; url?: string; headers: Record<string, string | string[] | undefined> }
  type Res = { writeHead(status: number, headers: Record<string, string>): void; end(body: string): void }
  export function createServer(handler: (req: Req, res: Res) => void): {
    listen(port: number, host: string, done: () => void): void
    address(): unknown
    close(done: () => void): void
  }
}
