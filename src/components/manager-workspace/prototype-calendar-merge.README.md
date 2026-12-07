# Calendar merge UI prototype

Question: can one manager-prepared combined event make duplicate cleanup understandable without reading two full source records?

Open `prototype-calendar-merge.html` directly in a browser. This standalone preview keeps the Today/Manager context without changing application routes or starting a development server. Everything is fixture-only and in memory. All action buttons are simulations; no network requests or real saves/deletions occur.

Variants: `?variant=A` (recommended proposed event first), B (guided review rail), C (editable event). The floating switcher and left/right keys cycle variants. The full contents of original records and minor metadata are secondary, collapsed by default.

Design: existing Albarque white/gray/green tokens, Segoe UI/Japanese system typography, left alignment, one strong resulting-event preview, and a visible footer rather than a large persistent composer. Useful seat and reminder details are extracted; stale delivery boilerplate is omitted. End time stays explicitly estimated. The primary action describes combination, while the nearby sentence explains removal of the extra all-day copy.

No design decision has been accepted yet. Production extraction, validation, approval, stale-source checks and save-before-delete behavior must be implemented properly after review; this prototype does not modify that logic.