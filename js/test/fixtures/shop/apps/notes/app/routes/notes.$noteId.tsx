export async function loader({ params }: { params: { noteId: string } }) {
  return { id: params.noteId };
}

export async function action() {
  return null;
}

export default function NotePage() {
  return null;
}
