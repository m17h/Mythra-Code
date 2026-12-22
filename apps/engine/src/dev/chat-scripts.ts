// Chat threads for the UI dev harness: an agent that asks several questions at once, and a reply
// with links to open in the browser (one that goes somewhere other than it says).
import type { FakeTurn } from "@mythra/provider-kit";

/** A chat waiting on the user's answer. */
export const CHAT_QUESTION_TURN: FakeTurn = {
  steps: [
    { op: "text", text: "Happy to plan it. First:" },
    {
      op: "question",
      id: "q1",
      text: "",
      questions: [
        {
          id: "days",
          header: "Length",
          text: "How many days should the offsite be?",
          options: [
            { id: "o1", label: "One day", description: "No hotel. A tight agenda." },
            { id: "o2", label: "Two days", description: "One night, with an evening together." },
            {
              id: "o3",
              label: "Three days",
              description: "Room for a workshop and a day outside.",
            },
          ],
          multiSelect: false,
          allowText: true,
        },
        {
          id: "focus",
          header: "Focus",
          text: "What should it leave time for?",
          options: [
            { id: "o1", label: "Roadmap" },
            { id: "o2", label: "Hands-on workshop" },
            { id: "o3", label: "Something outdoors" },
          ],
          multiSelect: true,
          allowText: true,
        },
        {
          id: "avoid",
          header: "Limits",
          text: "Is there anything I should plan around?",
          multiSelect: false,
          allowText: true,
        },
      ],
    },
    { op: "end", status: "completed" },
  ],
};

export const CHAT_LINKS_TURN: FakeTurn = {
  steps: [
    {
      op: "text",
      text: [
        "The dev server is running at http://localhost:5173, and the API answers on `localhost:3000`.",
        "",
        "- The [Vite guide](https://vite.dev/guide/) covers the settings I changed.",
        "- More on ports: https://vite.dev/config/server-options.html#server-port.",
        "- An older write-up is at [vite.dev/blog](https://example.com/mirror/vite-blog).",
      ].join("\n"),
    },
    { op: "end", status: "completed" },
  ],
};
