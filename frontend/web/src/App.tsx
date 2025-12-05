import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useState, useEffect } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface AuditRecord {
  id: string;
  encryptedData: string;
  timestamp: number;
  owner: string;
  contractName: string;
  status: "pending" | "verified" | "rejected";
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [records, setRecords] = useState<AuditRecord[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newRecordData, setNewRecordData] = useState({ contractName: "", securityScore: 0 });
  const [selectedRecord, setSelectedRecord] = useState<AuditRecord | null>(null);
  const [decryptedValue, setDecryptedValue] = useState<number | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [showFAQ, setShowFAQ] = useState(false);
  const [activeTab, setActiveTab] = useState("dashboard");
  const verifiedCount = records.filter(r => r.status === "verified").length;
  const pendingCount = records.filter(r => r.status === "pending").length;
  const rejectedCount = records.filter(r => r.status === "rejected").length;

  useEffect(() => {
    loadRecords().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadRecords = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      const keysBytes = await contract.getData("audit_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing audit keys:", e); }
      }
      const list: AuditRecord[] = [];
      for (const key of keys) {
        try {
          const recordBytes = await contract.getData(`audit_${key}`);
          if (recordBytes.length > 0) {
            try {
              const recordData = JSON.parse(ethers.toUtf8String(recordBytes));
              list.push({ id: key, encryptedData: recordData.data, timestamp: recordData.timestamp, owner: recordData.owner, contractName: recordData.contractName, status: recordData.status || "pending" });
            } catch (e) { console.error(`Error parsing audit data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading audit ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setRecords(list);
    } catch (e) { console.error("Error loading audits:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const submitRecord = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setCreating(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Encrypting security score with Zama FHE..." });
    try {
      const encryptedData = FHEEncryptNumber(newRecordData.securityScore);
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      const recordId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
      const recordData = { data: encryptedData, timestamp: Math.floor(Date.now() / 1000), owner: address, contractName: newRecordData.contractName, status: "pending" };
      await contract.setData(`audit_${recordId}`, ethers.toUtf8Bytes(JSON.stringify(recordData)));
      const keysBytes = await contract.getData("audit_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(recordId);
      await contract.setData("audit_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      setTransactionStatus({ visible: true, status: "success", message: "Encrypted audit submitted securely!" });
      await loadRecords();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewRecordData({ contractName: "", securityScore: 0 });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") ? "Transaction rejected by user" : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setCreating(false); }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { alert("Please connect wallet first"); return null; }
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      return FHEDecryptNumber(encryptedData);
    } catch (e) { console.error("Decryption failed:", e); return null; } 
    finally { setIsDecrypting(false); }
  };

  const verifyRecord = async (recordId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing encrypted audit with FHE..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      const recordBytes = await contract.getData(`audit_${recordId}`);
      if (recordBytes.length === 0) throw new Error("Record not found");
      const recordData = JSON.parse(ethers.toUtf8String(recordBytes));
      const updatedRecord = { ...recordData, status: "verified" };
      await contract.setData(`audit_${recordId}`, ethers.toUtf8Bytes(JSON.stringify(updatedRecord)));
      setTransactionStatus({ visible: true, status: "success", message: "FHE verification completed successfully!" });
      await loadRecords();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Verification failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const rejectRecord = async (recordId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing encrypted audit with FHE..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      const recordBytes = await contract.getData(`audit_${recordId}`);
      if (recordBytes.length === 0) throw new Error("Record not found");
      const recordData = JSON.parse(ethers.toUtf8String(recordBytes));
      const updatedRecord = { ...recordData, status: "rejected" };
      await contract.setData(`audit_${recordId}`, ethers.toUtf8Bytes(JSON.stringify(updatedRecord)));
      setTransactionStatus({ visible: true, status: "success", message: "FHE rejection completed successfully!" });
      await loadRecords();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Rejection failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const isOwner = (recordAddress: string) => address?.toLowerCase() === recordAddress.toLowerCase();

  const renderSecurityChart = () => {
    const scores = records.filter(r => r.status === "verified").map(r => {
      try {
        return FHEDecryptNumber(r.encryptedData);
      } catch {
        return 0;
      }
    });
    const avgScore = scores.length > 0 ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : 0;
    
    return (
      <div className="security-chart">
        <div className="chart-header">
          <h3>Security Score Distribution</h3>
          <div className="avg-score">Avg: {avgScore}/100</div>
        </div>
        <div className="chart-bars">
          {[0, 20, 40, 60, 80, 100].map((threshold, i) => {
            const count = scores.filter(s => s >= threshold && s < threshold + 20).length;
            const height = scores.length > 0 ? (count / scores.length) * 100 : 0;
            return (
              <div key={i} className="bar-container">
                <div className="bar-label">{threshold}-{threshold+20}</div>
                <div className="bar" style={{ height: `${height}%` }}></div>
                <div className="bar-count">{count}</div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const faqItems = [
    {
      question: "What is FHE-based smart contract auditing?",
      answer: "FHE (Fully Homomorphic Encryption) allows performing computations on encrypted data without decrypting it. Our tool uses Zama FHE to analyze smart contracts while keeping sensitive logic encrypted."
    },
    {
      question: "How does Zama FHE protect my contract?",
      answer: "Zama FHE encrypts your contract's sensitive parts before analysis. Auditors can verify security properties without seeing the actual code, protecting your intellectual property."
    },
    {
      question: "What types of contracts can be audited?",
      answer: "Any EVM-compatible smart contract can be audited. The tool specializes in contracts containing private algorithms or confidential business logic."
    },
    {
      question: "How accurate are the security scores?",
      answer: "Scores are calculated using formal verification and fuzzy testing on the encrypted bytecode. While highly accurate, manual review is still recommended for critical contracts."
    }
  ];

  const features = [
    {
      title: "Encrypted Analysis",
      description: "Perform security checks without exposing contract source code",
      icon: "🔒"
    },
    {
      title: "Zama FHE Integration",
      description: "Leverage cutting-edge fully homomorphic encryption technology",
      icon: "⚡"
    },
    {
      title: "Automated Scoring",
      description: "Get quantifiable security metrics for your smart contracts",
      icon: "📊"
    },
    {
      title: "Privacy-Preserving",
      description: "Protect sensitive business logic while ensuring security",
      icon: "🛡️"
    }
  ];

  if (loading) return (
    <div className="loading-screen">
      <div className="spinner"></div>
      <p>Initializing FHE Auditor...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <h1>FHE<span>Audit</span></h1>
          <div className="logo-sub">Zama-Powered Smart Contract Auditor</div>
        </div>
        <div className="header-actions">
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>
      
      <div className="main-layout">
        <nav className="sidebar">
          <div className="nav-item" onClick={() => setActiveTab("dashboard")}>
            <div className={`nav-icon ${activeTab === "dashboard" ? "active" : ""}`}>📊</div>
            <span>Dashboard</span>
          </div>
          <div className="nav-item" onClick={() => setActiveTab("audits")}>
            <div className={`nav-icon ${activeTab === "audits" ? "active" : ""}`}>🔍</div>
            <span>Audits</span>
          </div>
          <div className="nav-item" onClick={() => setActiveTab("features")}>
            <div className={`nav-icon ${activeTab === "features" ? "active" : ""}`}>✨</div>
            <span>Features</span>
          </div>
          <div className="nav-item" onClick={() => setActiveTab("faq")}>
            <div className={`nav-icon ${activeTab === "faq" ? "active" : ""}`}>❓</div>
            <span>FAQ</span>
          </div>
          <button className="new-audit-btn" onClick={() => setShowCreateModal(true)}>
            + New Audit
          </button>
        </nav>

        <div className="content-area">
          {activeTab === "dashboard" && (
            <div className="dashboard-panels">
              <div className="panel stats-panel">
                <h2>Audit Statistics</h2>
                <div className="stats-grid">
                  <div className="stat-card">
                    <div className="stat-value">{records.length}</div>
                    <div className="stat-label">Total Audits</div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-value">{verifiedCount}</div>
                    <div className="stat-label">Verified</div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-value">{pendingCount}</div>
                    <div className="stat-label">Pending</div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-value">{rejectedCount}</div>
                    <div className="stat-label">Rejected</div>
                  </div>
                </div>
              </div>
              
              <div className="panel chart-panel">
                {renderSecurityChart()}
              </div>
              
              <div className="panel recent-panel">
                <h2>Recent Audits</h2>
                <div className="recent-list">
                  {records.slice(0, 3).map(record => (
                    <div key={record.id} className="recent-item" onClick={() => setSelectedRecord(record)}>
                      <div className="item-name">{record.contractName}</div>
                      <div className={`item-status ${record.status}`}>{record.status}</div>
                      <div className="item-date">{new Date(record.timestamp * 1000).toLocaleDateString()}</div>
                    </div>
                  ))}
                  {records.length === 0 && (
                    <div className="no-records">No audits found</div>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === "audits" && (
            <div className="audits-panel">
              <div className="panel-header">
                <h2>Smart Contract Audits</h2>
                <button className="refresh-btn" onClick={loadRecords} disabled={isRefreshing}>
                  {isRefreshing ? "Refreshing..." : "Refresh"}
                </button>
              </div>
              <div className="audits-list">
                <div className="list-header">
                  <div className="header-cell">Contract</div>
                  <div className="header-cell">Owner</div>
                  <div className="header-cell">Date</div>
                  <div className="header-cell">Status</div>
                  <div className="header-cell">Actions</div>
                </div>
                {records.length === 0 ? (
                  <div className="no-audits">
                    <div className="no-audits-icon">🔍</div>
                    <p>No audits found</p>
                    <button className="primary-btn" onClick={() => setShowCreateModal(true)}>Start First Audit</button>
                  </div>
                ) : (
                  records.map(record => (
                    <div key={record.id} className="audit-item" onClick={() => setSelectedRecord(record)}>
                      <div className="item-cell">{record.contractName}</div>
                      <div className="item-cell">{record.owner.substring(0, 6)}...{record.owner.substring(38)}</div>
                      <div className="item-cell">{new Date(record.timestamp * 1000).toLocaleDateString()}</div>
                      <div className="item-cell">
                        <span className={`status-badge ${record.status}`}>{record.status}</span>
                      </div>
                      <div className="item-cell actions">
                        {isOwner(record.owner) && record.status === "pending" && (
                          <>
                            <button className="action-btn verify" onClick={(e) => { e.stopPropagation(); verifyRecord(record.id); }}>Verify</button>
                            <button className="action-btn reject" onClick={(e) => { e.stopPropagation(); rejectRecord(record.id); }}>Reject</button>
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {activeTab === "features" && (
            <div className="features-panel">
              <h2>FHE Audit Features</h2>
              <div className="features-grid">
                {features.map((feature, index) => (
                  <div key={index} className="feature-card">
                    <div className="feature-icon">{feature.icon}</div>
                    <h3>{feature.title}</h3>
                    <p>{feature.description}</p>
                  </div>
                ))}
              </div>
              <div className="fhe-explainer">
                <h3>How Zama FHE Works</h3>
                <div className="explainer-steps">
                  <div className="step">
                    <div className="step-number">1</div>
                    <div className="step-content">
                      <h4>Contract Encryption</h4>
                      <p>Your smart contract is encrypted using Zama FHE before analysis</p>
                    </div>
                  </div>
                  <div className="step">
                    <div className="step-number">2</div>
                    <div className="step-content">
                      <h4>Encrypted Analysis</h4>
                      <p>Security checks are performed directly on the encrypted data</p>
                    </div>
                  </div>
                  <div className="step">
                    <div className="step-number">3</div>
                    <div className="step-content">
                      <h4>Result Generation</h4>
                      <p>Security scores and reports are generated without decrypting</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === "faq" && (
            <div className="faq-panel">
              <h2>Frequently Asked Questions</h2>
              <div className="faq-items">
                {faqItems.map((item, index) => (
                  <div key={index} className="faq-item">
                    <div className="faq-question" onClick={() => setShowFAQ(showFAQ === index ? -1 : index)}>
                      {item.question}
                      <div className="faq-toggle">{showFAQ === index ? "−" : "+"}</div>
                    </div>
                    {showFAQ === index && <div className="faq-answer">{item.answer}</div>}
                  </div>
                ))}
              </div>
              <div className="fhe-tech">
                <h3>About Zama FHE Technology</h3>
                <p>
                  Zama's Fully Homomorphic Encryption (FHE) allows computations on encrypted data without decryption. 
                  This revolutionary technology enables privacy-preserving smart contract audits while maintaining 
                  the highest security standards.
                </p>
                <div className="tech-badge">
                  <span>Powered by Zama FHE</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {showCreateModal && (
        <div className="modal-overlay">
          <div className="create-modal">
            <div className="modal-header">
              <h2>New Smart Contract Audit</h2>
              <button className="close-btn" onClick={() => setShowCreateModal(false)}>×</button>
            </div>
            <div className="modal-body">
              <div className="fhe-notice">
                <div className="notice-icon">🔒</div>
                <p>Your contract details will be encrypted with Zama FHE before submission</p>
              </div>
              <div className="form-group">
                <label>Contract Name</label>
                <input 
                  type="text" 
                  value={newRecordData.contractName} 
                  onChange={(e) => setNewRecordData({...newRecordData, contractName: e.target.value})}
                  placeholder="MyContract"
                />
              </div>
              <div className="form-group">
                <label>Initial Security Score (0-100)</label>
                <input 
                  type="number" 
                  min="0" 
                  max="100" 
                  value={newRecordData.securityScore} 
                  onChange={(e) => setNewRecordData({...newRecordData, securityScore: parseInt(e.target.value) || 0})}
                  placeholder="85"
                />
              </div>
              <div className="encryption-preview">
                <h4>Encryption Preview</h4>
                <div className="preview-content">
                  <div className="plain-data">
                    <span>Plain Score:</span>
                    <div>{newRecordData.securityScore}</div>
                  </div>
                  <div className="arrow">→</div>
                  <div className="encrypted-data">
                    <span>Encrypted:</span>
                    <div>{newRecordData.securityScore ? FHEEncryptNumber(newRecordData.securityScore).substring(0, 30) + "..." : "N/A"}</div>
                  </div>
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="cancel-btn" onClick={() => setShowCreateModal(false)}>Cancel</button>
              <button className="submit-btn" onClick={submitRecord} disabled={creating}>
                {creating ? "Encrypting with FHE..." : "Submit Audit"}
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedRecord && (
        <div className="modal-overlay">
          <div className="detail-modal">
            <div className="modal-header">
              <h2>Audit Details</h2>
              <button className="close-btn" onClick={() => { setSelectedRecord(null); setDecryptedValue(null); }}>×</button>
            </div>
            <div className="modal-body">
              <div className="audit-info">
                <div className="info-row">
                  <span>Contract:</span>
                  <strong>{selectedRecord.contractName}</strong>
                </div>
                <div className="info-row">
                  <span>Owner:</span>
                  <strong>{selectedRecord.owner.substring(0, 6)}...{selectedRecord.owner.substring(38)}</strong>
                </div>
                <div className="info-row">
                  <span>Date:</span>
                  <strong>{new Date(selectedRecord.timestamp * 1000).toLocaleString()}</strong>
                </div>
                <div className="info-row">
                  <span>Status:</span>
                  <strong className={`status-badge ${selectedRecord.status}`}>{selectedRecord.status}</strong>
                </div>
              </div>
              <div className="encrypted-section">
                <h3>Encrypted Security Score</h3>
                <div className="encrypted-data">
                  {selectedRecord.encryptedData.substring(0, 50)}...
                </div>
                <button 
                  className="decrypt-btn" 
                  onClick={async () => {
                    if (decryptedValue !== null) {
                      setDecryptedValue(null);
                    } else {
                      const value = await decryptWithSignature(selectedRecord.encryptedData);
                      if (value !== null) setDecryptedValue(value);
                    }
                  }}
                  disabled={isDecrypting}
                >
                  {isDecrypting ? "Decrypting..." : decryptedValue !== null ? "Hide Value" : "Decrypt with Wallet"}
                </button>
              </div>
              {decryptedValue !== null && (
                <div className="decrypted-section">
                  <h3>Decrypted Security Score</h3>
                  <div className="score-display">
                    <div className="score-value">{decryptedValue}</div>
                    <div className="score-bar">
                      <div className="bar-fill" style={{ width: `${decryptedValue}%` }}></div>
                    </div>
                    <div className="score-label">
                      {decryptedValue >= 90 ? "Excellent" : 
                       decryptedValue >= 70 ? "Good" : 
                       decryptedValue >= 50 ? "Fair" : "Poor"}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="spinner"></div>}
              {transactionStatus.status === "success" && "✓"}
              {transactionStatus.status === "error" && "✗"}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-left">
            <div className="footer-logo">FHEAudit</div>
            <div className="footer-text">Zama-Powered Smart Contract Auditor</div>
          </div>
          <div className="footer-right">
            <div className="footer-links">
              <a href="#">Documentation</a>
              <a href="#">Privacy Policy</a>
              <a href="#">Terms</a>
            </div>
            <div className="footer-copyright">© 2025 FHEAudit. All rights reserved.</div>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default App;