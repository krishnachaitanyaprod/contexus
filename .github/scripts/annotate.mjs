// A reporter for node --test in CI: each failed test becomes an error annotation, shown on the run's summary page.
export default async function* annotate(source) {
  const esc = s => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  for await (const event of source) {
    if (event.type !== 'test:fail' || event.data.details?.type === 'suite') continue;
    const { name, file, line, details } = event.data;
    const err = details?.error?.cause ?? details?.error ?? {};
    const text = `${err.message ?? err}`.slice(0, 1500) + (err.stack ? `\n${String(err.stack).split('\n').filter(l => /test[\\/][^\\/]+\.test\.js/.test(l)).slice(0, 2).join('\n')}` : '');
    const where = file ? `file=${esc(file.replace(/^.*?[\\/]js[\\/]/, 'js/').replace(/\\/g, '/'))},line=${line ?? 1},` : '';
    yield `::error ${where}title=${esc(`${process.platform} node ${process.versions.node.split('.')[0]}: ${name}`.slice(0, 200))}::${esc(text)}\n`;
  }
}
