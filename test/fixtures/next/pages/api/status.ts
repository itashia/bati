export default function status(request: { method: string }) {
  if (request.method === 'GET') return 'ready';
}
