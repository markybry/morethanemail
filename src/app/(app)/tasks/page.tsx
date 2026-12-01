import { redirect } from "next/navigation";

// The summary and tasks now live in the board's side panel.
export default function Moved() {
  redirect("/l/INBOX");
}
