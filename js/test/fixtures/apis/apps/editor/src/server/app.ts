import express from 'express';

const app = express();
app.delete('/rest/workflows/:id', (req, res) => { res.status(204).end(); });
app.post('/api/v2/projects.archive', (req, res) => { res.status(204).end(); });
app.get('/api/v2/tags', (req, res) => { res.json([]); });
app.post('/api/v2/tags', (req, res) => { res.status(201).end(); });
app.put('/api/v2/tags/:id', (req, res) => { res.status(204).end(); });
app.delete('/api/v2/tags/:id', (req, res) => { res.status(204).end(); });
app.post('/api/v2/tags/:id/merge', (req, res) => { res.status(204).end(); });
app.post('/members/api/tags', (req, res) => { res.status(201).end(); });
app.listen(5678);
