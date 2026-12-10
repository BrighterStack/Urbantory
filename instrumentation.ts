// Runs once when the server starts. Starts the background work that must happen even when
// nobody has the app open (overnight alert checks, handing alerts to BUN OS).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Not on a developer's machine or in the local try-out, where the database is a throwaway.
  if (process.env.NODE_ENV !== "production") return;
  const { startBackgroundJobs } = await import("./lib/jobs");
  startBackgroundJobs();
}
