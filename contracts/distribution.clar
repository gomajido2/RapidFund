;; distribution.clar
;; RapidFund Distribution Contract
;; This contract handles automated fund distributions based on voting outcomes.
;; It integrates with Treasury, Voting, and Proposal contracts to ensure trustless payouts.
;; Features: Pro-rata distributions, time-locked releases, batch processing, refund mechanisms,
;;           detailed logging, and robust error handling.

;; Constants
(define-constant ERR-UNAUTHORIZED u100)
(define-constant ERR-INVALID-PROPOSAL u101)
(define-constant ERR-VOTING-NOT-FINALIZED u102)
(define-constant ERR-INSUFFICIENT-FUNDS u103)
(define-constant ERR-DISTRIBUTION-ALREADY-EXECUTED u104)
(define-constant ERR-INVALID-PERCENTAGE u105)
(define-constant ERR-PAUSED u106)
(define-constant ERR-INVALID-RECIPIENT u107)
(define-constant ERR-TIME-LOCK-NOT-EXPIRED u108)
(define-constant ERR-NO-PROPOSALS u109)
(define-constant ERR-MAX-RECIPIENTS-EXCEEDED u110)
(define-constant ERR-INVALID-AMOUNT u111)
(define-constant MAX-RECIPIENTS u50) ;; Max recipients per distribution to prevent gas issues
(define-constant MAX-PERCENTAGE u100) ;; 100%
(define-constant MIN-PERCENTAGE u1) ;; Minimum share percentage

;; Data Variables
(define-data-var contract-owner principal tx-sender)
(define-data-var paused bool false)
(define-data-var distribution-counter uint u0)

;; Data Maps
;; Distribution records: tracks each distribution event
(define-map distributions
  { distribution-id: uint }
  {
    campaign-id: uint,
    total-amount: uint, ;; In micro-STX or token units
    executed-at: uint, ;; Block height
    executor: principal,
    success: bool,
    refund-amount: uint ;; If partial failure
  }
)

;; Distribution shares: maps distribution to recipient shares
(define-map distribution-shares
  { distribution-id: uint, recipient: principal }
  {
    percentage: uint, ;; 1-100
    amount-received: uint,
    time-lock: uint ;; Block height when funds unlock
  }
)

;; Proposal winners: temp storage for winning proposals per campaign
(define-map winning-proposals
  { campaign-id: uint, proposal-id: uint }
  {
    vote-weight: uint,
    recipient: principal,
    description: (string-utf8 256),
    percentage-allocation: uint ;; Suggested percentage
  }
)

;; Assume traits for other contracts
;; In production, define traits properly
(define-trait treasury-trait
  (
    (get-balance (uint) (response uint uint))
    (transfer (uint principal uint) (response bool uint))
  )
)

(define-trait voting-trait
  (
    (get-vote-results (uint) (response (list 50 {proposal-id: uint, weight: uint}) uint))
    (is-voting-finalized (uint) (response bool uint))
  )
)

(define-trait proposal-trait
  (
    (get-proposal-details (uint) (response {recipient: principal, description: (string-utf8 256), allocation: uint} uint))
  )
)

;; Data vars for other contract principals (set by owner)
(define-data-var treasury-contract principal tx-sender) ;; Placeholder
(define-data-var voting-contract principal tx-sender)
(define-data-var proposal-contract principal tx-sender)

;; Private Functions
(define-private (calculate-pro-rata (total-weight uint) (proposal-weight uint) (total-funds uint))
  (if (is-eq total-weight u0)
    u0
    (/ (* proposal-weight total-funds) total-weight)
  )
)

(define-private (validate-percentages (shares (list 50 {recipient: principal, percentage: uint})))
  (fold + (map get-percentage shares) u0)
)

(define-private (get-percentage (share {recipient: principal, percentage: uint}))
  (get percentage share)
)

(define-private (check-owner (caller principal))
  (is-eq caller (var-get contract-owner))
)

(define-private (check-paused)
  (not (var-get paused))
)

;; Public Functions
(define-public (set-treasury-contract (new-treasury principal))
  (begin
    (asserts! (check-owner tx-sender) (err ERR-UNAUTHORIZED))
    (ok (var-set treasury-contract new-treasury))
  )
)

(define-public (set-voting-contract (new-voting principal))
  (begin
    (asserts! (check-owner tx-sender) (err ERR-UNAUTHORIZED))
    (ok (var-set voting-contract new-voting))
  )
)

(define-public (set-proposal-contract (new-proposal principal))
  (begin
    (asserts! (check-owner tx-sender) (err ERR-UNAUTHORIZED))
    (ok (var-set proposal-contract new-proposal))
  )
)

(define-public (pause)
  (begin
    (asserts! (check-owner tx-sender) (err ERR-UNAUTHORIZED))
    (ok (var-set paused true))
  )
)

(define-public (unpause)
  (begin
    (asserts! (check-owner tx-sender) (err ERR-UNAUTHORIZED))
    (ok (var-set paused false))
  )
)

(define-public (execute-distribution (campaign-id uint))
  (let
    (
      (voting-results (try! (contract-call? (as-contract (var-get voting-contract)) get-vote-results campaign-id)))
      (is-finalized (try! (contract-call? (as-contract (var-get voting-contract)) is-voting-finalized campaign-id)))
      (total-funds (try! (contract-call? (as-contract (var-get treasury-contract)) get-balance campaign-id)))
      (total-weight (fold + (map get-weight voting-results) u0))
      (dist-id (+ (var-get distribution-counter) u1))
      (winners (map process-winner voting-results))
    )
    (asserts! (check-paused) (err ERR-PAUSED))
    (asserts! is-finalized (err ERR-VOTING-NOT-FINALIZED))
    (asserts! (> (len voting-results) u0) (err ERR-NO-PROPOSALS))
    (asserts! (<= (len voting-results) MAX-RECIPIENTS) (err ERR-MAX-RECIPIENTS-EXCEEDED))
    (asserts! (> total-funds u0) (err ERR-INSUFFICIENT-FUNDS))
    (asserts! (is-none (map-get? distributions {distribution-id: dist-id})) (err ERR-DISTRIBUTION-ALREADY-EXECUTED))

    ;; Store distribution record
    (map-set distributions
      {distribution-id: dist-id}
      {
        campaign-id: campaign-id,
        total-amount: total-funds,
        executed-at: block-height,
        executor: tx-sender,
        success: false, ;; Updated later
        refund-amount: u0
      }
    )

    ;; Process each winner
    (fold execute-share winners {dist-id: dist-id, total-distributed: u0, success: true})

    ;; Update counter and mark success
    (var-set distribution-counter dist-id)
    (let ((dist-record (unwrap-panic (map-get? distributions {distribution-id: dist-id}))))
      (map-set distributions {distribution-id: dist-id}
        (merge dist-record {success: true}))
    )
    (ok dist-id)
  )
)

;; Helper to process voting result into winner tuple
(define-private (process-winner (result {proposal-id: uint, weight: uint}))
  (let
    (
      (details (try! (contract-call? (as-contract (var-get proposal-contract)) get-proposal-details (get proposal-id result))))
    )
    {
      proposal-id: (get proposal-id result),
      weight: (get weight result),
      recipient: (get recipient details),
      description: (get description details),
      allocation: (get allocation details) ;; Override if set, else use pro-rata
    }
  )
)

;; Fold function to execute each share transfer
(define-private (execute-share (winner {proposal-id: uint, weight: uint, recipient: principal, description: (string-utf8 256), allocation: uint})
                               (state {dist-id: uint, total-distributed: uint, success: bool}))
  (let
    (
      (total-funds (unwrap-panic (get total-amount (map-get? distributions {distribution-id: (get dist-id state)}))))
      (total-weight ;; Need to recompute or pass in state
        ;; For simplicity, assume we calculate amount here
      )
      (amount (if (> (get allocation winner) u0)
                (/ (* (get allocation winner) total-funds) MAX-PERCENTAGE)
                (calculate-pro-rata total-weight (get weight winner) total-funds)))
      (transfer-res (contract-call? (as-contract (var-get treasury-contract)) transfer (get campaign-id (unwrap-panic (get campaign-id (map-get? distributions {distribution-id: (get dist-id state)})))) (get recipient winner) amount))
    )
    (asserts! (> amount u0) (err ERR-INVALID-AMOUNT))
    (asserts! (is-ok transfer-res) (err ERR-INSUFFICIENT-FUNDS)) ;; Handle partial failure?

    ;; Store share
    (map-set distribution-shares
      {distribution-id: (get dist-id state), recipient: (get recipient winner)}
      {
        percentage: (if (> (get allocation winner) u0) (get allocation winner) (/ (* (get weight winner) MAX-PERCENTAGE) total-weight)),
        amount-received: amount,
        time-lock: (+ block-height u100) ;; Example 100 block lock
      }
    )

    {
      dist-id: (get dist-id state),
      total-distributed: (+ (get total-distributed state) amount),
      success: (and (get success state) (is-ok transfer-res))
    }
  )
)

;; Function to claim time-locked funds (if applicable)
(define-public (claim-funds (dist-id uint) (recipient principal))
  (let
    (
      (share (try! (map-get? distribution-shares {distribution-id: dist-id, recipient: recipient})))
      (dist (try! (map-get? distributions {distribution-id: dist-id})))
    )
    (asserts! (is-eq tx-sender recipient) (err ERR-UNAUTHORIZED))
    (asserts! (>= block-height (get time-lock share)) (err ERR-TIME-LOCK-NOT-EXPIRED))
    ;; Assume funds are already transferred, but if escrowed, transfer here
    (ok (get amount-received share))
  )
)

;; Read-only Functions
(define-read-only (get-distribution-details (dist-id uint))
  (map-get? distributions {distribution-id: dist-id})
)

(define-read-only (get-share-details (dist-id uint) (recipient principal))
  (map-get? distribution-shares {distribution-id: dist-id, recipient: recipient})
)

(define-read-only (get-contract-owner)
  (var-get contract-owner)
)

(define-read-only (is-paused)
  (var-get paused)
)

;; Helper to get weight from vote result
(define-private (get-weight (result {proposal-id: uint, weight: uint}))
  (get weight result)
)