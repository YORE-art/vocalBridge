#pragma once
#include "BridgeQueue.h"
#include <atomic>
#include <string>
#include <thread>
#include <vector>
#include <functional>
#include <optional>
#include <chrono>
#include <random>
#include <sstream>
#include <iomanip>
#include <cstring>
#include <cctype>
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <sys/socket.h>
#include <fcntl.h>
#include <unistd.h>
#include <cerrno>
#endif

namespace zi {
#ifdef _WIN32
using Sock=SOCKET;
constexpr Sock bad=INVALID_SOCKET;
inline void closeSock(Sock s){if(s!=bad)closesocket(s);}
inline bool nonblocking(Sock s){u_long one=1;return ioctlsocket(s,FIONBIO,&one)==0;}
inline bool wouldBlock(){return WSAGetLastError()==WSAEWOULDBLOCK;}
inline int sendBytes(Sock s,const char* b,int n){return ::send(s,b,n,0);}
#else
using Sock=int;
constexpr Sock bad=-1;
inline void closeSock(Sock s){if(s!=bad)::close(s);}
inline bool nonblocking(Sock s){return fcntl(s,F_SETFL,fcntl(s,F_GETFL,0)|O_NONBLOCK)==0;}
inline bool wouldBlock(){return errno==EAGAIN||errno==EWOULDBLOCK;}
inline int sendBytes(Sock s,const char* b,int n){return int(::send(s,b,n,MSG_NOSIGNAL));}
#endif
struct Asset {std::string bytes,mime;};
class LocalServer {
    using Clock=std::chrono::steady_clock;
    struct Client{Sock fd=bad;std::string request,pending;size_t sent=0;bool stream=false,handled=false,dead=false;Clock::time_point last=Clock::now();};
    BridgeQueue& queue;
    std::function<std::optional<Asset>(const std::string&)> asset;
    Sock listener=bad;
    std::thread worker;
    std::atomic<bool> running{false};
    uint16_t port=0;
    std::string token;
#ifdef _WIN32
    bool winsock=false;
#endif
    std::vector<Client> clients;
    static std::string randomToken(){
        std::random_device rd;std::ostringstream s;
        for(int i=0;i<8;i++)s<<std::hex<<std::setw(8)<<std::setfill('0')<<uint32_t(rd());
        return s.str();
    }
    static std::string header(std::string s,std::string k){
        std::istringstream input(s);std::string line;
        std::getline(input,line);
        while(std::getline(input,line)){
            if(!line.empty()&&line.back()=='\r')line.pop_back();
            auto pos=line.find(':');if(pos==std::string::npos)continue;
            std::string name=line.substr(0,pos);
            for(char& c:name)c=char(std::tolower(static_cast<unsigned char>(c)));
            if(name==k){auto val=line.substr(pos+1);auto i=val.find_first_not_of(" \t");return i==std::string::npos?"":val.substr(i);}
        }return {};
    }
    static std::string headers(const std::string& status,const std::string& mime){
        return "HTTP/1.1 "+status+"\r\nContent-Type: "+mime+"\r\nConnection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin\r\nContent-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'\r\n";
    }
    void response(Client& c,const std::string& status,const std::string& mime,const std::string& body){
        c.pending=headers(status,mime)+"Content-Length: "+std::to_string(body.size())+"\r\n\r\n"+body;c.sent=0;c.handled=true;
    }
    void request(Client& c) {
        std::istringstream req(c.request);std::string method,path,version;req>>method>>path>>version;
        const auto host="127.0.0.1:"+std::to_string(port),origin=header(c.request,"origin"),site=header(c.request,"sec-fetch-site");
        if(method!="GET"||header(c.request,"host")!=host||(!origin.empty()&&origin!="http://"+host)||site=="cross-site"){
            response(c,"403 Forbidden","text/plain","Local session only.");return;
        }
        std::string prefix="/"+token+"/";
        if(path.rfind(prefix,0)!=0){response(c,"404 Not Found","text/plain","Open VocalRoom from your plugin.");return;}
        std::string name=path.substr(prefix.size());if(name.empty())name="index.html";
        if(name=="pcm"){
            if(queue.enabled.load()){response(c,"409 Conflict","text/plain","Another capture is already connected.");return;}
            queue.discard();queue.enabled.store(true,std::memory_order_release);
            c.stream=true;c.handled=true;c.pending=headers("200 OK","application/octet-stream")+"Transfer-Encoding: chunked\r\n\r\n";c.sent=0;return;
        }
        auto file=asset(name);if(!file){response(c,"404 Not Found","text/plain","Not found.");return;}
        response(c,"200 OK",file->mime,file->bytes);
    }
    void disconnect(Client& c){
        if(c.dead)return;
        c.dead=true;closeSock(c.fd);c.fd=bad;
        if(c.stream){queue.enabled.store(false,std::memory_order_release);queue.discard();c.stream=false;}
    }
    void loop(){
        while(running.load(std::memory_order_acquire)){
            for(int i=0;i<8;i++){
                Sock fd=::accept(listener,nullptr,nullptr);if(fd==bad)break;
                if(clients.size()>=12||!nonblocking(fd)){closeSock(fd);continue;}
                Client c;c.fd=fd;clients.push_back(std::move(c));
            }
            for(auto& c:clients){
                if(c.dead)continue;
                auto now=Clock::now();
                char buf[4096];int got=int(::recv(c.fd,buf,sizeof(buf),0));
                if(got==0){disconnect(c);continue;}
                if(got<0&&!wouldBlock()){disconnect(c);continue;}
                if(got>0){
                    if(c.handled){disconnect(c);continue;}
                    c.last=now;c.request.append(buf,size_t(got));
                    if(c.request.size()>8192){disconnect(c);continue;}
                    if(c.request.find("\r\n\r\n")!=std::string::npos)request(c);
                }
                if(c.stream&&c.sent==c.pending.size()){
                    c.pending.clear();c.sent=0;Packet p;
                    // Bound each send batch. Receiver handles arbitrary TCP boundaries.
                    for(int i=0;i<12&&queue.pop(p);++i){
                        const auto n=16u+p.frames*8u;std::ostringstream hex;hex<<std::hex<<n<<"\r\n";
                        c.pending+=hex.str();
                        c.pending.append(reinterpret_cast<const char*>(&p),16);
                        c.pending.append(reinterpret_cast<const char*>(p.pcm.data()),p.frames*8u);c.pending+="\r\n";
                    }
                    if(c.pending.empty())c.last=now;
                }
                if(c.sent<c.pending.size()){
                    const size_t n=std::min<size_t>(c.pending.size()-c.sent,65536);
                    int sent=sendBytes(c.fd,c.pending.data()+c.sent,int(n));
                    if(sent>0){c.sent+=size_t(sent);c.last=now;}
                    else if(sent==0||(sent<0&&!wouldBlock())){disconnect(c);continue;}
                }
                if(!c.stream&&c.handled&&c.sent==c.pending.size()){disconnect(c);continue;}
                if(now-c.last>std::chrono::seconds(3)){disconnect(c);continue;}
            }
            clients.erase(std::remove_if(clients.begin(),clients.end(),[](auto& c){return c.dead;}),clients.end());
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        for(auto& c:clients)disconnect(c);
        clients.clear();queue.enabled.store(false);queue.discard();
    }
public:
    LocalServer(BridgeQueue& q,std::function<std::optional<Asset>(const std::string&)> a):queue(q),asset(std::move(a)){}
    ~LocalServer(){stop();}
    bool start(){
        if(running.load())return true;
#ifdef _WIN32
        WSADATA w;if(WSAStartup(MAKEWORD(2,2),&w)!=0)return false;winsock=true;
#endif
        listener=::socket(AF_INET,SOCK_STREAM,IPPROTO_TCP);if(listener==bad){stop();return false;}
        sockaddr_in addr{};addr.sin_family=AF_INET;addr.sin_addr.s_addr=htonl(INADDR_LOOPBACK);addr.sin_port=0;
        if(::bind(listener,reinterpret_cast<sockaddr*>(&addr),sizeof(addr))!=0||::listen(listener,12)!=0||!nonblocking(listener)){stop();return false;}
#ifdef _WIN32
        int len=sizeof(addr);
#else
        socklen_t len=sizeof(addr);
#endif
        if(getsockname(listener,reinterpret_cast<sockaddr*>(&addr),&len)!=0){stop();return false;}
        port=ntohs(addr.sin_port);token=randomToken();running.store(true);
        try{worker=std::thread([this]{loop();});}catch(...){stop();return false;}return true;
    }
    void stop(){
        running.store(false);if(worker.joinable())worker.join();closeSock(listener);listener=bad;port=0;
#ifdef _WIN32
        if(winsock){WSACleanup();winsock=false;}
#endif
    }
    bool isRunning()const{return running.load();}
    std::string url()const{return port?"http://127.0.0.1:"+std::to_string(port)+"/"+token+"/":"";}
};
}
