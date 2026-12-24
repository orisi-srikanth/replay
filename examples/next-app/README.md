# Next.js Integration Example

Load the SDK with `data-consent="false"` so anonymous pre-login visits are not recorded, then tie `start` / `stop` to your authenticated session state:

```tsx
import Script from "next/script";
import { useEffect } from "react";

export function BrightconeAuthReplay({ userPid }: { userPid: string | null }) {
  useEffect(() => {
    if (userPid) {
      window.BrightconeReplay?.start({ userId: userPid });
    }
  }, [userPid]);

  return (
    <Script
      src={process.env.NEXT_PUBLIC_REPLAY_SDK_URL}
      data-project-key={process.env.NEXT_PUBLIC_REPLAY_PROJECT_KEY}
      data-api-base-url={process.env.NEXT_PUBLIC_REPLAY_API_BASE_URL}
      data-consent="false"
      strategy="afterInteractive"
    />
  );
}
```

Before clearing client auth state during logout, call `await window.BrightconeReplay?.stop("logout")`.
