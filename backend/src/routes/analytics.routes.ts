import { Router } from 'express';
import { getForecast, simulateForecast, getPayPeriod, getSpendingAnalysis, getNetWorthNow } from '../controllers/analytics.controller';
import { authenticate } from '../middleware/auth';

const router = Router();

router.use(authenticate);

router.get('/forecast', getForecast);
router.post('/forecast/simulate', simulateForecast);
router.get('/pay-period', getPayPeriod);
router.get('/spending', getSpendingAnalysis);
router.get('/net-worth', getNetWorthNow);

export default router;
