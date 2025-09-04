// distribution.test.ts
import { describe, expect, it, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes
}

interface DistributionRecord {
  campaignId: number;
  totalAmount: number;
  executedAt: number;
  executor: string;
  success: boolean;
  refundAmount: number;
}

interface ShareRecord {
  percentage: number;
  amountReceived: number;
  timeLock: number;
}

interface Winner {
  proposalId: number;
  weight: number;
  recipient: string;
  description: string;
  allocation: number;
}

interface ContractState {
  owner: string;
  paused: boolean;
  distributionCounter: number;
  distributions: Map<number, DistributionRecord>;
  distributionShares: Map<string, ShareRecord>; // Key: `${distId}-${recipient}`
  treasuryContract: string;
  votingContract: string;
  proposalContract: string;
  // Mocked data for dependencies
  mockVotingResults: Map<number, {proposalId: number; weight: number}[]>;
  mockVotingFinalized: Map<number, boolean>;
  mockProposalDetails: Map<number, {recipient: string; description: string; allocation: number}>;
  mockTreasuryBalances: Map<number, number>;
  mockTransfers: {campaignId: number; recipient: string; amount: number}[]; // Log transfers
}

class DistributionContractMock {
  private state: ContractState = {
    owner: "deployer",
    paused: false,
    distributionCounter: 0,
    distributions: new Map(),
    distributionShares: new Map(),
    treasuryContract: "treasury",
    votingContract: "voting",
    proposalContract: "proposal",
    mockVotingResults: new Map(),
    mockVotingFinalized: new Map(),
    mockProposalDetails: new Map(),
    mockTreasuryBalances: new Map(),
    mockTransfers: [],
  };

  private ERR_UNAUTHORIZED = 100;
  private ERR_INVALID_PROPOSAL = 101;
  private ERR_VOTING_NOT_FINALIZED = 102;
  private ERR_INSUFFICIENT_FUNDS = 103;
  private ERR_DISTRIBUTION_ALREADY_EXECUTED = 104;
  private ERR_INVALID_PERCENTAGE = 105;
  private ERR_PAUSED = 106;
  private ERR_INVALID_RECIPIENT = 107;
  private ERR_TIME_LOCK_NOT_EXPIRED = 108;
  private ERR_NO_PROPOSALS = 109;
  private ERR_MAX_RECIPIENTS_EXCEEDED = 110;
  private ERR_INVALID_AMOUNT = 111;
  private MAX_RECIPIENTS = 50;
  private MAX_PERCENTAGE = 100;
  private currentBlockHeight = 1000; // Mock block height

  // Mock setters for test setup
  setMockVotingResults(campaignId: number, results: {proposalId: number; weight: number}[]): void {
    this.state.mockVotingResults.set(campaignId, results);
  }

  setMockVotingFinalized(campaignId: number, finalized: boolean): void {
    this.state.mockVotingFinalized.set(campaignId, finalized);
  }

  setMockProposalDetails(proposalId: number, details: {recipient: string; description: string; allocation: number}): void {
    this.state.mockProposalDetails.set(proposalId, details);
  }

  setMockTreasuryBalance(campaignId: number, balance: number): void {
    this.state.mockTreasuryBalances.set(campaignId, balance);
  }

  getMockTransfers(): {campaignId: number; recipient: string; amount: number}[] {
    return this.state.mockTransfers;
  }

  advanceBlockHeight(blocks: number): void {
    this.currentBlockHeight += blocks;
  }

  // Contract functions
  setTreasuryContract(caller: string, newTreasury: string): ClarityResponse<boolean> {
    if (caller !== this.state.owner) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.treasuryContract = newTreasury;
    return { ok: true, value: true };
  }

  setVotingContract(caller: string, newVoting: string): ClarityResponse<boolean> {
    if (caller !== this.state.owner) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.votingContract = newVoting;
    return { ok: true, value: true };
  }

  setProposalContract(caller: string, newProposal: string): ClarityResponse<boolean> {
    if (caller !== this.state.owner) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.proposalContract = newProposal;
    return { ok: true, value: true };
  }

  pause(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.owner) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.paused = true;
    return { ok: true, value: true };
  }

  unpause(caller: string): ClarityResponse<boolean> {
    if (caller !== this.state.owner) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.paused = false;
    return { ok: true, value: true };
  }

  executeDistribution(caller: string, campaignId: number): ClarityResponse<number> {
    if (this.state.paused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const votingResults = this.state.mockVotingResults.get(campaignId) ?? [];
    const isFinalized = this.state.mockVotingFinalized.get(campaignId) ?? false;
    const totalFunds = this.state.mockTreasuryBalances.get(campaignId) ?? 0;
    const totalWeight = votingResults.reduce((sum, res) => sum + res.weight, 0);
    const distId = this.state.distributionCounter + 1;

    if (!isFinalized) {
      return { ok: false, value: this.ERR_VOTING_NOT_FINALIZED };
    }
    if (votingResults.length === 0) {
      return { ok: false, value: this.ERR_NO_PROPOSALS };
    }
    if (votingResults.length > this.MAX_RECIPIENTS) {
      return { ok: false, value: this.ERR_MAX_RECIPIENTS_EXCEEDED };
    }
    if (totalFunds === 0) {
      return { ok: false, value: this.ERR_INSUFFICIENT_FUNDS };
    }
    if (this.state.distributions.has(distId)) {
      return { ok: false, value: this.ERR_DISTRIBUTION_ALREADY_EXECUTED };
    }

    // Store distribution
    this.state.distributions.set(distId, {
      campaignId,
      totalAmount: totalFunds,
      executedAt: this.currentBlockHeight,
      executor: caller,
      success: false,
      refundAmount: 0,
    });

    let totalDistributed = 0;
    let success = true;

    for (const result of votingResults) {
      const details = this.state.mockProposalDetails.get(result.proposalId);
      if (!details) {
        success = false;
        continue;
      }
      const allocation = details.allocation > 0 ? details.allocation : (result.weight * this.MAX_PERCENTAGE) / totalWeight;
      const amount = details.allocation > 0
        ? (details.allocation * totalFunds) / this.MAX_PERCENTAGE
        : (result.weight * totalFunds) / totalWeight;

      if (amount === 0) {
        success = false;
        continue;
      }

      // Mock transfer
      this.state.mockTransfers.push({ campaignId, recipient: details.recipient, amount });
      this.state.mockTreasuryBalances.set(campaignId, (this.state.mockTreasuryBalances.get(campaignId) ?? 0) - amount);

      // Store share
      const shareKey = `${distId}-${details.recipient}`;
      this.state.distributionShares.set(shareKey, {
        percentage: allocation,
        amountReceived: amount,
        timeLock: this.currentBlockHeight + 100,
      });

      totalDistributed += amount;
    }

    // Update distribution
    const dist = this.state.distributions.get(distId)!;
    this.state.distributions.set(distId, { ...dist, success, refundAmount: totalFunds - totalDistributed });

    this.state.distributionCounter = distId;
    return { ok: true, value: distId };
  }

  claimFunds(caller: string, distId: number, recipient: string): ClarityResponse<number> {
    const shareKey = `${distId}-${recipient}`;
    const share = this.state.distributionShares.get(shareKey);
    if (!share) {
      return { ok: false, value: this.ERR_INVALID_RECIPIENT };
    }
    const dist = this.state.distributions.get(distId);
    if (!dist) {
      return { ok: false, value: this.ERR_INVALID_PROPOSAL };
    }
    if (caller !== recipient) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (this.currentBlockHeight < share.timeLock) {
      return { ok: false, value: this.ERR_TIME_LOCK_NOT_EXPIRED };
    }
    return { ok: true, value: share.amountReceived };
  }

  getDistributionDetails(distId: number): ClarityResponse<DistributionRecord | null> {
    return { ok: true, value: this.state.distributions.get(distId) ?? null };
  }

  getShareDetails(distId: number, recipient: string): ClarityResponse<ShareRecord | null> {
    const shareKey = `${distId}-${recipient}`;
    return { ok: true, value: this.state.distributionShares.get(shareKey) ?? null };
  }

  getContractOwner(): ClarityResponse<string> {
    return { ok: true, value: this.state.owner };
  }

  isPaused(): ClarityResponse<boolean> {
    return { ok: true, value: this.state.paused };
  }
}

// Test setup
const accounts = {
  deployer: "deployer",
  executor: "wallet_1",
  recipient1: "wallet_2",
  recipient2: "wallet_3",
};

describe("DistributionContract", () => {
  let contract: DistributionContractMock;

  beforeEach(() => {
    contract = new DistributionContractMock();
  });

  it("should allow owner to set dependency contracts", () => {
    const setTreasury = contract.setTreasuryContract(accounts.deployer, "new_treasury");
    expect(setTreasury).toEqual({ ok: true, value: true });

    const setVoting = contract.setVotingContract(accounts.deployer, "new_voting");
    expect(setVoting).toEqual({ ok: true, value: true });

    const setProposal = contract.setProposalContract(accounts.deployer, "new_proposal");
    expect(setProposal).toEqual({ ok: true, value: true });
  });

  it("should prevent non-owner from setting dependencies", () => {
    const setTreasury = contract.setTreasuryContract(accounts.executor, "new_treasury");
    expect(setTreasury).toEqual({ ok: false, value: 100 });
  });

  it("should allow owner to pause and unpause", () => {
    const pause = contract.pause(accounts.deployer);
    expect(pause).toEqual({ ok: true, value: true });
    expect(contract.isPaused()).toEqual({ ok: true, value: true });

    const unpause = contract.unpause(accounts.deployer);
    expect(unpause).toEqual({ ok: true, value: true });
    expect(contract.isPaused()).toEqual({ ok: true, value: false });
  });

  it("should execute distribution with pro-rata allocation", () => {
    const campaignId = 1;
    contract.setMockVotingFinalized(campaignId, true);
    contract.setMockVotingResults(campaignId, [
      { proposalId: 1, weight: 60 },
      { proposalId: 2, weight: 40 },
    ]);
    contract.setMockProposalDetails(1, { recipient: accounts.recipient1, description: "Proposal 1", allocation: 0 });
    contract.setMockProposalDetails(2, { recipient: accounts.recipient2, description: "Proposal 2", allocation: 0 });
    contract.setMockTreasuryBalance(campaignId, 1000);

    const exec = contract.executeDistribution(accounts.executor, campaignId);
    expect(exec).toEqual({ ok: true, value: 1 });

    const transfers = contract.getMockTransfers();
    expect(transfers).toEqual([
      { campaignId: 1, recipient: accounts.recipient1, amount: 600 },
      { campaignId: 1, recipient: accounts.recipient2, amount: 400 },
    ]);

    const distDetails = contract.getDistributionDetails(1);
    expect(distDetails.value).toEqual(expect.objectContaining({ success: true, totalAmount: 1000, refundAmount: 0 }));

    const share1 = contract.getShareDetails(1, accounts.recipient1);
    expect(share1.value).toEqual({ percentage: 60, amountReceived: 600, timeLock: 1100 });

    const share2 = contract.getShareDetails(1, accounts.recipient2);
    expect(share2.value).toEqual({ percentage: 40, amountReceived: 400, timeLock: 1100 });
  });

  it("should execute distribution with fixed allocation", () => {
    const campaignId = 2;
    contract.setMockVotingFinalized(campaignId, true);
    contract.setMockVotingResults(campaignId, [
      { proposalId: 3, weight: 100 },
    ]);
    contract.setMockProposalDetails(3, { recipient: accounts.recipient1, description: "Fixed", allocation: 80 });
    contract.setMockTreasuryBalance(campaignId, 1000);

    const exec = contract.executeDistribution(accounts.executor, campaignId);
    expect(exec).toEqual({ ok: true, value: 1 });

    const transfers = contract.getMockTransfers();
    expect(transfers).toEqual([
      { campaignId: 2, recipient: accounts.recipient1, amount: 800 },
    ]);

    const distDetails = contract.getDistributionDetails(1);
    expect(distDetails.value).toEqual(expect.objectContaining({ success: true, refundAmount: 200 })); // Remaining refunded implicitly
  });

  it("should prevent execution if not finalized", () => {
    const campaignId = 3;
    contract.setMockVotingFinalized(campaignId, false);

    const exec = contract.executeDistribution(accounts.executor, campaignId);
    expect(exec).toEqual({ ok: false, value: 102 });
  });

  it("should prevent execution if paused", () => {
    contract.pause(accounts.deployer);
    const exec = contract.executeDistribution(accounts.executor, 1);
    expect(exec).toEqual({ ok: false, value: 106 });
  });

  it("should allow claiming after time lock", () => {
    // Setup from previous test-like
    const campaignId = 4;
    contract.setMockVotingFinalized(campaignId, true);
    contract.setMockVotingResults(campaignId, [{ proposalId: 4, weight: 100 }]);
    contract.setMockProposalDetails(4, { recipient: accounts.recipient1, description: "Claim", allocation: 0 });
    contract.setMockTreasuryBalance(campaignId, 1000);

    contract.executeDistribution(accounts.executor, campaignId);

    let claim = contract.claimFunds(accounts.recipient1, 1, accounts.recipient1);
    expect(claim).toEqual({ ok: false, value: 108 }); // Not expired

    contract.advanceBlockHeight(101);

    claim = contract.claimFunds(accounts.recipient1, 1, accounts.recipient1);
    expect(claim).toEqual({ ok: true, value: 1000 });
  });
});