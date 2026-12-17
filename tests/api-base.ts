const port = process.env.API_PORT ?? '3001';
export const apiBase = `http://127.0.0.1:${port}`;
export const eventsSocketUrl = `ws://127.0.0.1:${port}/api/events/ws`;
