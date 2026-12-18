import express from 'express';
import ordersRouter from './routes/orders.js';
import healthRoutes from './routes/health.js';

const app = express();
app.use(express.json());
app.use('/api/orders', ordersRouter);
app.use('/api', healthRoutes());

app.listen(process.env.PORT ?? 3000);
