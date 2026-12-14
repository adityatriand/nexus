import { useState } from "react";
import { Button } from "@/components/ui/button";

type Props = {
  disabled: boolean;
  sending: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
};

export function Composer({ disabled, sending, onSend, onStop }: Props) {
  const [text, setText] = useState("");

  const send = () => {
    if (!text.trim()) return;
    onSend(text);
    setText("");
  };

  return (
    <div className="flex items-end gap-2 border-t border-border p-3">
      <label htmlFor="composer" className="sr-only">
        Message
      </label>
      <textarea
        id="composer"
        className="min-h-10 flex-1 resize-none rounded-md border border-input bg-transparent p-3 text-sm"
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
      {sending ? (
        <Button type="button" variant="outline" className="h-10" onClick={onStop}>
          Stop
        </Button>
      ) : (
        <Button type="button" className="h-10" disabled={disabled} onClick={send}>
          Send
        </Button>
      )}
    </div>
  );
}
