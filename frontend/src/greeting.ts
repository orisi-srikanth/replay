const GREETING_BOUNDARIES = [5, 12, 17, 21];

export function greetingFor(date: Date): string {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  if (hour >= 17 && hour < 21) return "Good evening";
  return "Good night";
}

function nextGreetingBoundary(date: Date): Date {
  for (const hour of GREETING_BOUNDARIES) {
    const boundary = new Date(date);
    boundary.setHours(hour, 0, 0, 0);
    if (boundary.getTime() > date.getTime()) return boundary;
  }

  const tomorrow = new Date(date);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(GREETING_BOUNDARIES[0], 0, 0, 0);
  return tomorrow;
}

export function startDashboardGreeting(name: string, heading: HTMLElement): () => void {
  let timer: number | undefined;
  let stopped = false;
  const firstName = name.trim().split(/\s+/)[0] || name.trim();

  const update = (): void => {
    if (stopped || !heading.isConnected) return;

    const now = new Date();
    const sparkle = document.createElement("span");
    sparkle.textContent = "✦";
    heading.replaceChildren(
      document.createTextNode(`${greetingFor(now)}, ${firstName} `),
      sparkle,
    );

    timer = window.setTimeout(
      update,
      Math.max(0, nextGreetingBoundary(now).getTime() - now.getTime()),
    );
  };

  update();
  return () => {
    stopped = true;
    if (timer !== undefined) window.clearTimeout(timer);
  };
}
