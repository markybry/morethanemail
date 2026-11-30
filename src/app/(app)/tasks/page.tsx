import { redirect } from "next/navigation";

// The summary and tasks now live on the board, as its List and Tasks tabs.
export default function Moved() {
  redirect("/l/INBOX");
}
