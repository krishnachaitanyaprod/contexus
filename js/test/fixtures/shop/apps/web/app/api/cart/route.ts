export async function GET() {
  return Response.json({ items: [] });
}

export async function POST(request: Request) {
  const item = await request.json();
  return Response.json(item, { status: 201 });
}
