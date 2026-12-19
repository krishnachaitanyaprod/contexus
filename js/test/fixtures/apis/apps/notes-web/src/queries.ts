import { gql } from '@apollo/client';

export const PURGE_OLD = gql`
  # Clears notes past their time.
  mutation PurgeOld($dry: Boolean = false) {
    done: purgeNotes @include(if: true)
  }
`;
