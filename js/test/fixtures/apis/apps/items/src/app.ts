import express from 'express';
import { router } from './controllers/users';

const app = express();
app.use('/api', router);
export default app;
