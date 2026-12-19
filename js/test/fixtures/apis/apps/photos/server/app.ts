import express from 'express';
import { EventRepository, JobRepository } from './jobs';
import { PhotoService } from './photo.service';

const app = express();
const photos = new PhotoService(new EventRepository(), new JobRepository());

app.delete('/api/photos', async (req, res) => {
  await photos.deleteAll(req.body.ids, req.body.force);
  res.status(204).end();
});

export default app;
