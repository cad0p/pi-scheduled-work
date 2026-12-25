# Changelog

## 0.0.1-20261225.0

- The listener: an open main session holds one question at a source and puts one line in the chat
  when the answer is yes. Configuration is `<agent dir>/scheduled-work.json`; the package holds no
  address, no token and no words of anyone's.
- One wake per unread state, one repeat after `repeatAfterMinutes`, and nothing after that: a line
  still unread is a person's to see on the screen that already says so.
- A drop is a pause, not an error: 1, 2, 3, 5, 8, 13, 15 seconds, and the place is never moved by a
  failure. A door that holds no questions is said once and never asked again.
- Subagents never listen (`subagents:role`), so a child cannot wake its parent.
