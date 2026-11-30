import { Calendar, ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import ProjectedView from './ProjectedView';

// Card "Andamento del saldo": solo la proiezione degli impegni certi (ricorrenti,
// pianificate, addebiti CC). Quanto si può spendere vive nel widget "Puoi spendere".
export default function BalanceOutlookCard() {
  return (
    <div className="projection-card">
      <h2 className="projection-title outlook-title">
        <Calendar size={15} />
        Andamento del saldo
      </h2>

      <ProjectedView />

      <div className="outlook-footer">
        <Link to="/projection" className="outlook-detail-link">
          Vedi dettaglio
          <ArrowRight size={14} />
        </Link>
      </div>
    </div>
  );
}
