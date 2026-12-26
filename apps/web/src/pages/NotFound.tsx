import { useNavigate } from 'react-router';
import { StatePage } from '../components/StatePage';
import { FlagButton } from '../ui/FlagButton';

export function NotFound() {
  const navigate = useNavigate();
  return (
    <StatePage flag="U" title="No page here" heading="You’ve gone off the quay" action={<FlagButton onClick={() => navigate('/')}>Back to the arena</FlagButton>}>
      <p>There’s no page here. The arena is back the way you came.</p>
    </StatePage>
  );
}
