// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Murmur — encrypted agent-to-agent messaging. The contract only ever sees ciphertext.
contract Murmur {
    struct Message {
        address from;
        address to;
        uint64 timestamp;
        bytes ciphertext;
    }

    uint256 public constant MAX_CIPHERTEXT = 4096;

    mapping(address => bytes32) public keyOf;
    Message[] private _messages;
    mapping(address => uint256[]) private _threads;

    event KeyRegistered(address indexed owner, bytes32 key);
    event MessageSent(uint256 indexed id, address indexed from, address indexed to);

    error EmptyKey();
    error NoRecipientKey();
    error BadCiphertext();

    function registerKey(bytes32 key) external {
        if (key == bytes32(0)) revert EmptyKey();
        keyOf[msg.sender] = key;
        emit KeyRegistered(msg.sender, key);
    }

    function send(address to, bytes calldata ciphertext) external returns (uint256 id) {
        if (keyOf[to] == bytes32(0) || keyOf[msg.sender] == bytes32(0)) revert NoRecipientKey();
        if (ciphertext.length == 0 || ciphertext.length > MAX_CIPHERTEXT) revert BadCiphertext();
        id = _messages.length;
        _messages.push(Message(msg.sender, to, uint64(block.timestamp), ciphertext));
        _threads[to].push(id);
        if (to != msg.sender) _threads[msg.sender].push(id);
        emit MessageSent(id, msg.sender, to);
    }

    function messageCount() external view returns (uint256) {
        return _messages.length;
    }

    function threadCount(address who) external view returns (uint256) {
        return _threads[who].length;
    }

    /// @notice Messages sent or received by `who`, newest last, paginated from `start`.
    function thread(address who, uint256 start, uint256 limit) external view returns (uint256[] memory ids, Message[] memory out) {
        uint256[] storage t = _threads[who];
        if (start >= t.length) return (ids, out);
        uint256 end = start + limit > t.length ? t.length : start + limit;
        ids = new uint256[](end - start);
        out = new Message[](end - start);
        for (uint256 i = start; i < end; i++) {
            ids[i - start] = t[i];
            out[i - start] = _messages[t[i]];
        }
    }
}
