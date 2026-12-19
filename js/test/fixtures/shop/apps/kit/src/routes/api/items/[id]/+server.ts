export async function GET({ params }: { params: { id: string } }) {
  return new Response(params.id);
}

export const DELETE = async () => new Response(null, { status: 204 });
