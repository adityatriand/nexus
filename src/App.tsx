import { useCallback, useState } from "react";
import { Splash } from "@/components/Splash";
import { Button } from "@/components/ui/button";

export default function App() {
  const [splash, setSplash] = useState(true);
  const hideSplash = useCallback(() => setSplash(false), []);

  return (
    <>
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-4 text-center">
        <img src="/nexus-mark.svg" alt="" width={72} height={72} />
        <h1 className="font-display text-3xl font-semibold tracking-wide">nexus</h1>
        <p className="max-w-md text-muted-foreground">Coding agent on free LLM APIs. Providers, router and agent arrive in the next phases.</p>
        <Button disabled>Open project</Button>
      </main>
      {splash && <Splash onDone={hideSplash} />}
    </>
  );
}
